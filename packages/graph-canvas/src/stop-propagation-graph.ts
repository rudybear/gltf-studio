// Pure, dependency-free helpers shared by map-graph.ts (derived badge state)
// and graph-edit-ext.ts (add/remove/migrate commands) for the spec-correct
// "stop propagation" model (specs/ux-graph-canvas.md UX-512/UX-513):
// KHR_node_selectability / KHR_node_hoverability define NO `stopPropagation`
// configuration — a handler stops propagation by activating an
// `event/stopPropagation` node whose `event` ref input is wired from the
// handler's own `event` output (KHR_interactivity Specification.adoc,
// "Event Control Operations").

export const HANDLER_EVENT_OPS = new Set(["event/onSelect", "event/onHoverIn", "event/onHoverOut"]);
export const STOP_PROPAGATION_OP = "event/stopPropagation";

export type StopGraphShape = {
  declarations?: Array<{ op: string }>;
  nodes?: Array<{
    declaration: number;
    configuration?: Record<string, { value?: unknown[] } | undefined>;
    values?: Record<string, unknown>;
    flows?: Record<string, { node: number; socket: string } | undefined>;
  }>;
};

/** Indices of every `event/stopPropagation` node whose `event` input is wired from `handlerIndex`'s `event` output. */
export function findStopPropagationNodes(graph: StopGraphShape, handlerIndex: number): number[] {
  const out: number[] = [];
  (graph.nodes ?? []).forEach((node, i) => {
    if (graph.declarations?.[node.declaration]?.op !== STOP_PROPAGATION_OP) return;
    const ref = node.values?.event as { node?: unknown; socket?: unknown } | undefined;
    if (ref && ref.node === handlerIndex && (ref.socket === undefined || ref.socket === "event")) out.push(i);
  });
  return out;
}

/** True when a handler still carries the legacy, non-spec `configuration.stopPropagation` key (any value). */
export function hasLegacyStopPropagation(node: { configuration?: Record<string, unknown> } | undefined): boolean {
  return !!node?.configuration && Object.prototype.hasOwnProperty.call(node.configuration, "stopPropagation");
}
