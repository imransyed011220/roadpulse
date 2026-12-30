/**
 * Free, zero-API-key OpenFreeMap vector style URLs for MapLibre GL JS.
 */

export const DEFAULT_BASE_STYLE = "light";

export const MAP_STYLES = {
  light: {
    id: "light",
    label: "Light",
    style: "https://tiles.openfreemap.org/styles/positron",
  },
  street: {
    id: "street",
    label: "Street",
    style: "https://tiles.openfreemap.org/styles/liberty",
  },
  dark: {
    id: "dark",
    label: "Dark",
    style: "https://tiles.openfreemap.org/styles/dark",
  },
};

export const MAP_STYLE_LIST = Object.values(MAP_STYLES);
