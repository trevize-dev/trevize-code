// Match the sidebar gap during a drag, before pointer-up commits its visibility. A collapsed
// sidebar can keep its rail on screen, which already clears that much of the controls.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:pl-[max(var(--workspace-gutter-start),calc(var(--workspace-titlebar-content-left)-var(--sidebar-collapsed-inset,0px)))] [[data-sidebar-drag-state=collapsed]_&]:pl-[max(var(--workspace-gutter-start),calc(var(--workspace-titlebar-content-left)-var(--sidebar-collapsed-inset,0px)))] max-md:[[data-sidebar-state=expanded]_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state]_&]:transition-none!";
