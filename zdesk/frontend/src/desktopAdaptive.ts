// The paint worker measures queuing and painting for each batch separately.
// These observations describe the local renderer. They cannot establish
// network latency; in particular a quiet desktop may receive no batches at all.
export type RenderSample = {
  frames: number;
  congested: number;
  queueMs: number | null;
  drawMs: number | null;
};

export function renderSample(
  frames: number,
  slow: number,
  queue: number,
  draw: number,
): RenderSample {
  return {
    frames,
    congested: slow,
    queueMs: frames ? Math.round(queue / frames) : null,
    drawMs: frames ? Math.round(draw / frames) : null,
  };
}

export function canAdapt(
  dynamic: boolean,
  displays: number,
  width: number,
  height: number,
) {
  // At 80%, never request less than 960 × 540 in landscape or its
  // equivalent in portrait. A second display makes the layout indivisible.
  return (
    dynamic &&
    displays < 2 &&
    Math.max(width, height) >= 1200 &&
    Math.min(width, height) >= 675
  );
}

function qualifies(sample: RenderSample, reduced: boolean) {
  if (!reduced) {
    return sample.congested * 3 >= sample.frames;
  }
  return (
    sample.congested === 0 &&
    (sample.queueMs ?? Infinity) < 12 &&
    (sample.drawMs ?? Infinity) < 18
  );
}

// Require four seconds of frequent stalls before reducing the number of
// pixels, then at least twenty seconds at that size and twelve seconds of
// consistently fast rendering before trying full resolution again.
export function adaptivePolicy() {
  let reduced = false;
  let sustained = 0;
  let hold = 0;
  return (enabled: boolean, elapsed: number, sample: RenderSample | null) => {
    if (!enabled) {
      reduced = false;
      sustained = 0;
      hold = 0;
      return false;
    }
    hold = Math.max(0, hold - elapsed);
    if (!sample || sample.frames < 5 || elapsed < 900 || elapsed > 2500) {
      sustained = 0;
      return reduced;
    }
    sustained = qualifies(sample, reduced) ? sustained + elapsed : 0;
    const transition = reduced
      ? { after: 12000, dwell: 10000 }
      : { after: 4000, dwell: 20000 };
    if (hold === 0 && sustained >= transition.after) {
      reduced = !reduced;
      hold = transition.dwell;
      sustained = 0;
    }
    return reduced;
  };
}
