const paths: Record<string, string> = {
  lock: 'M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10M12 14V17',
  edit: 'M4 16 16 4 20 8 8 20 4 20ZM14 6 18 10',
  panel: 'M4 4H20V20H4ZM10 4V20',
  cube: 'M12 2 21 7V17L12 22 3 17V7ZM3 7 12 12 21 7M12 12V22',
  map: 'M3 5 9 3 15 5 21 3V19L15 21 9 19 3 21ZM9 3V19M15 5V21',
  folder: 'M3 19V5H10L12 8H20V11M3 19 6 11H22L19 19Z',
  save: 'M12 3V15M7 10 12 15 17 10M4 15V20H20V15',
  down: 'M5 9 12 16 19 9',
  close: 'M5 5 19 19M5 19 19 5',
  help: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM9.5 9A2.5 2.5 0 1 1 13 11.3Q12 12 12 14M12 17V16.8',
  stack: 'M2 19 10 4 15 13 18 9 23 19ZM7 10 10 12 12 9',
  layers: 'M2 7 12 2 22 7 12 12ZM2 12 12 17 22 12M2 17 12 22 22 17',
  wave: 'M2 12Q7 4 12 12T22 12M2 18Q7 10 12 18T22 18',
  steps: 'M2 19H8V13H14V7H22',
  sun: 'M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12ZM12 1V4M12 20V23M1 12H4M20 12H23M4 4 6 6M18 18 20 20M4 20 6 18M18 6 20 4',
  split: 'M4 4H20V20H4ZM12 2V22M7 7V17',
  reset: 'M4 10A8.5 8.5 0 1 1 5 17M4 4V10H10',
  full: 'M3 9V3H9M15 3H21V9M21 15V21H15M9 21H3V15',
  target: 'M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12ZM12 1V7M12 17V23M1 12H7M17 12H23',
};
export function icons() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-icon]')) {
    el.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
      paths[el.dataset.icon!] +
      '"/></svg>';
  }
}
