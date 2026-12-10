// Trevize: a cloud thread's messages are stored under the id the sandbox
// derives from the send's command id, not the id the composer picked. These
// helpers map those ids back, so the composer's pending message (a queued one
// above all) is matched by the message the thread then shows.
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils";

/** UUIDv5 namespace of Trevize's `sandbox-agent code thread send` message ids. */
const SEND_MESSAGE_ID_NAMESPACE = "b0f6c1d2-5e7a-4c3b-9d8e-2f1a6b7c8d9e";

/** The id the sandbox stores a message sent with `commandId` under. */
export function messageIdForCommand(commandId: string): string {
  const namespace = hexToBytes(SEND_MESSAGE_ID_NAMESPACE.replaceAll("-", ""));
  const name = utf8ToBytes(commandId.toLowerCase());
  const input = new Uint8Array(namespace.length + name.length);
  input.set(namespace);
  input.set(name, namespace.length);
  const hash = sha1(input).slice(0, 16);
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytesToHex(hash);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** `value` with every string that is a key of `ids` replaced by its value. */
export function rewriteMessageIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((entry) => rewriteMessageIds(entry, ids));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, rewriteMessageIds(entry, ids)]),
    );
  }
  return value;
}
