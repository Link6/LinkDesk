import assert from "node:assert/strict";
import { test } from "node:test";
import { physicalCode, physicalRoute, sendResolvedCombo } from "./keyRoute.ts";
import { MacKeyboardTranslator } from "./macKeys.ts";

test("a Mac host uses one Command translator only for a non-Mac guest", () => {
  for (const remoteMac of [false, true]) {
    for (const enabled of [false, true]) {
      const route = physicalRoute(true, remoteMac, enabled, "office");
      const expected = enabled && !remoteMac ? "ControlLeft" : "MetaLeft";
      const translator = new MacKeyboardTranslator();
      const sent = [
        { code: "MetaLeft", pressed: true, meta: true },
        { code: "KeyC", pressed: true, meta: true },
        // macOS can swallow the letter's keyup. The translator releases
        // both on Command up even in pass-through mode.
        { code: "MetaLeft", pressed: false, meta: false },
      ]
        .flatMap((event) =>
          translator.translate(
            { ...event, caps: false },
            route === "commandToControl",
          ),
        )
        .map((key) => [physicalCode(key.code, route), key.pressed]);
      assert.deepEqual(sent, [
        [expected, true],
        ["KeyC", true],
        ["KeyC", false],
        [expected, false],
      ]);
    }
  }
});

test("PC physical Alt, Option and Win have distinct roles only on a Mac guest", () => {
  const keys = ["AltLeft", "AltRight", "MetaLeft"];
  for (const remoteMac of [false, true]) {
    for (const mode of [
      undefined,
      "native",
      "office",
      "developer",
      "custom",
    ] as const) {
      const route = physicalRoute(false, remoteMac, true, mode);
      assert.deepEqual(
        keys.map((key) => physicalCode(key, route)),
        remoteMac && mode !== "native"
          ? ["MetaLeft", "AltRight", "MetaRight"]
          : keys,
      );
    }
  }
});

test("resolved guest chords keep their Command side and CapsLock and release in reverse", () => {
  const codes = Object.freeze(["MetaLeft", "ShiftLeft", "KeyZ"]);
  const sent: string[] = [];
  sendResolvedCombo(codes, true, (key) => {
    assert.equal(key.type, "key");
    assert.equal(key.caps, true);
    sent.push((key.pressed ? "+" : "-") + key.code);
  });
  assert.deepEqual(sent, [
    "+MetaLeft",
    "+ShiftLeft",
    "+KeyZ",
    "-KeyZ",
    "-ShiftLeft",
    "-MetaLeft",
  ]);
});
