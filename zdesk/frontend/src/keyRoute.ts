import { altAsCommand } from "./altAsCommand.ts";
import type { DesktopConfig } from "./linkDesk.ts";
import type { ClientMsg } from "./protocol.ts";

type PhysicalRoute = "commandToControl" | "altToCommand" | "native";

// The two directions are mutually exclusive. A Mac host uses the existing
// Command translator, including its handling of missing Command keyups.
export function physicalRoute(
  macHost: boolean,
  remoteMac: boolean,
  convertCommand: boolean,
  keyMode?: DesktopConfig["keyMode"],
): PhysicalRoute {
  if (macHost) {
    return convertCommand && !remoteMac ? "commandToControl" : "native";
  }
  return remoteMac && keyMode !== "native" ? "altToCommand" : "native";
}

export function physicalCode(code: string, route: PhysicalRoute) {
  return route === "altToCommand" ? altAsCommand(code) : code;
}

// All these codes already name keys on the guest. A LinkDesk Ctrl+C and a
// soft-keyboard Command+C must both emit left Command. Passing either back
// through physicalCode would turn it into a physical PC's Windows key.
export function sendResolvedCombo(
  codes: readonly string[],
  caps: boolean,
  send: (message: Extract<ClientMsg, { type: "key" }>) => void,
) {
  for (const code of codes) {
    send({ type: "key", code, pressed: true, caps });
  }
  for (let i = codes.length - 1; i >= 0; i -= 1) {
    send({ type: "key", code: codes[i], pressed: false, caps });
  }
}
