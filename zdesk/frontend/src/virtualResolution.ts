// Logical dimensions. The Mac renders these at 1× or 2×, following the
// viewing display, within the virtual display's 3840×2160 backing store.
const presets = [
  [800, 600],
  [1024, 768],
  [1280, 720],
  [1280, 800],
  [1440, 900],
  [1600, 900],
  [1920, 1080],
  [1920, 1200],
  [2560, 1440],
  [3840, 2160],
] as const;

function resolutionId([w, h]: (typeof presets)[number]) {
  return `${w}x${h}` as const;
}

export type VirtualResolution = "auto" | ReturnType<typeof resolutionId>;

export function isVirtualResolution(
  value: unknown,
): value is VirtualResolution {
  return (
    value === "auto" || presets.some((size) => resolutionId(size) === value)
  );
}

export function virtualResolutionOptions(
  w: number,
  h: number,
  density: number,
) {
  const backingScale = density >= 1.5 ? 2 : 1;
  const options = presets
    .filter(
      ([width, height]) =>
        width * backingScale <= 3840 && height * backingScale <= 2160,
    )
    .map((size) => ({ id: resolutionId(size), w: size[0], h: size[1] }));
  const recommended =
    options.filter((size) => size.w <= w && size.h <= h).at(-1) ?? options[0];
  return { options, recommended };
}

export function virtualResolutionSize(
  selection: VirtualResolution,
  w: number,
  h: number,
  density: number,
) {
  const { options, recommended } = virtualResolutionOptions(w, h, density);
  return options.find((option) => option.id === selection) ?? recommended;
}
