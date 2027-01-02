/**
 * Copyright 2026 Daniela Petruzalek
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Custom 24x24 (1.75px stroke) monochrome SVG icons and Cat-Verse logo helper.
// Zero OS emojis in UI chrome.

export function brandLogoSVG(filterId: string, size = 22): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="${size}" height="${size}" fill="none" style="overflow:visible;flex-shrink:0" aria-hidden="true">
  <defs>
    <filter id="${filterId}" x="-15%" y="-15%" width="130%" height="130%">
      <feMorphology in="SourceAlpha" operator="dilate" radius="4" result="expanded"/>
      <feFlood flood-color="#FFFBF5" result="haloColor"/>
      <feComposite in="haloColor" in2="expanded" operator="in" result="whiteRim"/>
      <feMerge>
        <feMergeNode in="whiteRim"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>
  <g filter="url(#${filterId})">
    <g transform="translate(5, 5) scale(0.95)">
      <path d="M14 96 C38 82, 74 108, 114 86" stroke="#4A355E" stroke-width="11" stroke-linecap="round"/>
      <path d="M14 96 C38 82, 74 108, 114 86" stroke="#FDBA74" stroke-width="5.6" stroke-linecap="round"/>
      <path d="M56 93 C70 96, 84 114, 110 108" stroke="#4A355E" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M56 93 C70 96, 84 114, 110 108" stroke="#86EFAC" stroke-width="4" stroke-linecap="round"/>
      <circle cx="30" cy="91" r="6" fill="#FEF08A" stroke="#4A355E" stroke-width="3.6"/>
      <circle cx="98" cy="92" r="5.5" fill="#C7D2FE" stroke="#4A355E" stroke-width="3.6"/>
      <path d="M38 62 C38 35, 52 24, 70 24 C88 24, 100 36, 100 60 L100 84 C94 88, 88 80, 82 84 C76 88, 70 80, 64 84 C58 88, 52 80, 46 84 C41 87, 38 82, 38 76 Z" fill="#FFFBF5" stroke="#4A355E" stroke-width="5.2" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="M43 74 C52 71, 60 77, 68 74 C76 71, 86 76, 95 73 L95 81 C90 83, 86 78, 81 81 C76 84, 70 78, 64 81 C58 84, 52 78, 46 81 Z" fill="#C7D2FE"/>
      <circle cx="59" cy="51" r="4" fill="#4A355E"/>
      <circle cx="77" cy="51" r="4" fill="#4A355E"/>
      <ellipse cx="52" cy="58" rx="4.2" ry="2.6" fill="#FDA4AF"/>
      <ellipse cx="84" cy="58" rx="4.2" ry="2.6" fill="#FDA4AF"/>
      <path d="M64 58 C66 61, 70 61, 72 58" stroke="#4A355E" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M90 66 C100 50, 114 38, 116 22 C104 28, 92 42, 86 60 Z" fill="#FDA4AF" stroke="#4A355E" stroke-width="4.4" stroke-linejoin="round"/>
      <path d="M84 68 L92 60 L96 64 L86 72 Z" fill="#FEF08A" stroke="#4A355E" stroke-width="3.4" stroke-linejoin="round"/>
      <path d="M82 73 L86 69" stroke="#4A355E" stroke-width="3.8" stroke-linecap="round"/>
    </g>
    <g transform="translate(9, 7) scale(0.9)">
      <path d="M6 19 L3 3 L17 11 C21 10 27 10 31 11 L45 3 L42 19 C45 22 46 26 46 30 C46 39 37 45 24 45 C11 45 2 39 2 30 C2 26 3 22 6 19 Z" fill="#FFFBF5" stroke="#4A355E" stroke-width="4.4" stroke-linejoin="round"/>
      <path d="M9 16 L8 9 L15 13 Z" fill="#FDA4AF"/>
      <path d="M39 16 L40 9 L33 13 Z" fill="#FDA4AF"/>
      <path d="M12.5 29 L16.5 24 L20.5 29" stroke="#4A355E" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M27.5 29 L31.5 24 L35.5 29" stroke="#4A355E" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="24" cy="32.5" r="2.3" fill="#FDA4AF"/>
      <line x1="-2" y1="27" x2="6" y2="28" stroke="#4A355E" stroke-width="2.9" stroke-linecap="round"/>
      <line x1="-2" y1="33" x2="6" y2="33" stroke="#4A355E" stroke-width="2.9" stroke-linecap="round"/>
      <line x1="42" y1="28" x2="50" y2="27" stroke="#4A355E" stroke-width="2.9" stroke-linecap="round"/>
      <line x1="42" y1="33" x2="50" y2="33" stroke="#4A355E" stroke-width="2.9" stroke-linecap="round"/>
    </g>
  </g>
</svg>`;
}

const iconWrap = (paths: string, size = 16) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const icons = {
  mic: (s = 16) => iconWrap('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/><path d="M8 21h8"/>', s),
  stop: (s = 16) => iconWrap('<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>', s),
  note: (s = 16) => iconWrap('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>', s),
  file: (s = 16) => iconWrap('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', s),
  image: (s = 16) => iconWrap('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5-9 9"/>', s),
  video: (s = 16) => iconWrap('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/>', s),
  url: (s = 16) => iconWrap('<path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07"/>', s),
  branch: (s = 16) => iconWrap('<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="10" r="2.5"/><path d="M6 8.5v7"/><path d="M6 15.5c0-4 12-1 12-3"/>', s),
  connect: (s = 16) => iconWrap('<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="12" r="2.5"/><path d="M7.5 12h9"/><path d="m14 9 3 3-3 3"/>', s),
  cluster: (s = 16) => iconWrap('<rect x="3" y="3" width="18" height="18" rx="4" stroke-dasharray="3 2.5"/><circle cx="9" cy="10" r="2"/><circle cx="15" cy="14" r="2"/>', s),
  fit: (s = 16) => iconWrap('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>', s),
  settings: (s = 16) => iconWrap('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', s),
  folder: (s = 16) => iconWrap('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', s),
  plus: (s = 16) => iconWrap('<path d="M12 5v14"/><path d="M5 12h14"/>', s),
  close: (s = 16) => iconWrap('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', s),
  trash: (s = 16) => iconWrap('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>', s),
  attach: (s = 16) => iconWrap('<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', s),
  send: (s = 16) => iconWrap('<path d="M22 2 11 13"/><path d="m22 2-7 20-4-9-9-4z"/>', s),
  materialise: (s = 16) => iconWrap('<path d="M12 3v3"/><path d="M12 18v3"/><path d="M3 12h3"/><path d="M18 12h3"/><path d="m5.6 5.6 2.1 2.1"/><path d="m16.3 16.3 2.1 2.1"/><path d="m18.4 5.6-2.1 2.1"/><path d="m7.7 16.3-2.1 2.1"/><circle cx="12" cy="12" r="3"/>', s),
  chevronUp: (s = 16) => iconWrap('<path d="m18 15-6-6-6 6"/>', s),
  arrowRight: (s = 16) => iconWrap('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>', s),
  arrowBoth: (s = 16) => iconWrap('<path d="M5 12h14"/><path d="m9 8-4 4 4 4"/><path d="m15 8 4 4-4 4"/>', s),
  search: (s = 16) => iconWrap('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', s),
  skills: (s = 16) => iconWrap('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M9 8h6"/><path d="M9 12h4"/>', s),
  check: (s = 16) => iconWrap('<polyline points="20 6 9 17 4 12"/>', s),
  edit: (s = 16) => iconWrap('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', s),
  externalLink: (s = 16) => iconWrap('<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>', s),
  refresh: (s = 16) => iconWrap('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>', s),
  undo: (s = 16) => iconWrap('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>', s),
  redo: (s = 16) => iconWrap('<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>', s),
  illustrate: (s = 16) => iconWrap('<path d="M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z"/><path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7"/>', s),
  arc: (s = 16) => iconWrap('<path d="M4 17 C 6 6, 18 6, 20 17" stroke-dasharray="3 2.5"/><polyline points="17 14 20 17 22 13"/>', s),
  task: (s = 16) => iconWrap('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>', s),
  exportImage: (s = 16) => iconWrap('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', s),
  history: (s = 16) => iconWrap('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>', s),
  alignLeft: (s = 16) => iconWrap('<line x1="4" y1="4" x2="4" y2="20"/><rect x="8" y="6" width="12" height="4" rx="1"/><rect x="8" y="14" width="8" height="4" rx="1"/>', s),
  alignCenterH: (s = 16) => iconWrap('<line x1="12" y1="3" x2="12" y2="21"/><rect x="5" y="6" width="14" height="4" rx="1"/><rect x="7" y="14" width="10" height="4" rx="1"/>', s),
  alignRight: (s = 16) => iconWrap('<line x1="20" y1="4" x2="20" y2="20"/><rect x="4" y="6" width="12" height="4" rx="1"/><rect x="8" y="14" width="8" height="4" rx="1"/>', s),
  alignTop: (s = 16) => iconWrap('<line x1="4" y1="4" x2="20" y2="4"/><rect x="6" y="8" width="4" height="12" rx="1"/><rect x="14" y="8" width="4" height="8" rx="1"/>', s),
  alignCenterV: (s = 16) => iconWrap('<line x1="3" y1="12" x2="21" y2="12"/><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="7" width="4" height="10" rx="1"/>', s),
  alignBottom: (s = 16) => iconWrap('<line x1="4" y1="20" x2="20" y2="20"/><rect x="6" y="4" width="4" height="12" rx="1"/><rect x="14" y="8" width="4" height="8" rx="1"/>', s),
  distributeH: (s = 16) => iconWrap('<line x1="4" y1="4" x2="4" y2="20"/><line x1="20" y1="4" x2="20" y2="20"/><rect x="9.5" y="6" width="5" height="12" rx="1"/>', s),
  distributeV: (s = 16) => iconWrap('<line x1="4" y1="4" x2="20" y2="4"/><line x1="4" y1="20" x2="20" y2="20"/><rect x="6" y="9.5" width="12" height="5" rx="1"/>', s),
};

export function kindIcon(kind: string, size = 14): string {
  switch (kind) {
    case 'voice': return icons.mic(size);
    case 'image': return icons.image(size);
    case 'video': return icons.video(size);
    case 'url': return icons.url(size);
    case 'file': return icons.file(size);
    case 'research': return icons.search(size);
    case 'task': return icons.task(size);
    case 'version': return icons.history(size);
    default: return icons.note(size);
  }
}
