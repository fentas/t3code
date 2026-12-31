import { observeResize } from "~/lib/observeResize";

/**
 * Fork: a ref callback that writes the chat column's width to `--chat-column-width`.
 * The "two-thirds" chat width reads it, so nested lanes all get the same pixel width.
 */
export function trackChatColumnWidth(column: HTMLElement | null): (() => void) | undefined {
  if (!column) return undefined;
  const write = () => column.style.setProperty("--chat-column-width", `${column.clientWidth}px`);
  write();
  return observeResize(column, write);
}
