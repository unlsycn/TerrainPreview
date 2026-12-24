export interface Style {
  mode: string;
  exaggeration: number;
  sun: number;
  altitude: number;
  snow: number;
  shadows: boolean;
  shaded: boolean;
  contour: boolean;
  water: boolean;
  blocks: boolean;
}
export const defaults: Style = {
  mode: 'natural',
  exaggeration: 1,
  sun: 304,
  altitude: 34,
  snow: 470,
  shadows: true,
  shaded: true,
  contour: false,
  water: true,
  blocks: false,
};
