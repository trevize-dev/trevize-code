import { create } from "zustand";

import type { AppSettingsBreadcrumbSubItem } from "./types";

interface SettingsBreadcrumbTrailState {
  readonly items: ReadonlyArray<AppSettingsBreadcrumbSubItem>;
  readonly setItems: (items: ReadonlyArray<AppSettingsBreadcrumbSubItem>) => void;
}

export const useSettingsBreadcrumbTrailStore = create<SettingsBreadcrumbTrailState>((set) => ({
  items: [],
  setItems: (items) => set({ items }),
}));

export function setSettingsBreadcrumbSubTrail(
  items: ReadonlyArray<AppSettingsBreadcrumbSubItem>,
): void {
  useSettingsBreadcrumbTrailStore.getState().setItems(items);
}
