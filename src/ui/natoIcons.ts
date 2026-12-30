import type { SquadState, UnitKind, VehicleState } from '../sim/types';

export type NatoIconName =
  // Unit APP-6 symbols
  | 'INFANTRY'
  | 'MG'
  | 'AT'
  | 'RECON'
  | 'ENGINEER'
  | 'MEDIC'
  | 'IFV'
  | 'MBT'
  | 'TRUCK'
  | 'DIGGER'
  | 'DRONE'
  // Command & UI icons
  | 'AUDIO_ON'
  | 'AUDIO_OFF'
  | 'PAUSE'
  | 'PLAY'
  | 'SMOKE'
  | 'ARTILLERY'
  | 'WARNING'
  | 'TARGET'
  | 'TROPHY'
  | 'RADIO'
  | 'FLAG'
  | 'LOCK'
  | 'TRENCH'
  | 'COVER'
  | 'SAVE'
  | 'LOAD'
  | 'SETTINGS'
  | 'CAMERA'
  | 'EYE'
  | 'HELP'
  | 'PERF'
  // Additional tactical HUD glyphs (replaces all raw OS emojis/symbols)
  | 'MOVE'
  | 'ATTACK'
  | 'GARRISON'
  | 'RETREAT'
  | 'SUPPLY'
  | 'CLOSE'
  | 'MENU'
  | 'STAR'
  | 'CHECK'
  | 'CHEVRON_UP'
  | 'SHIELD'
  | 'DOT'
  | 'DOWNLOAD'
  | 'UPLOAD'
  | 'TRASH'
  | 'BOLT';

const ICON_BODY: Record<NatoIconName, string> = {
  // ---- NATO APP-6 unit symbols (24x24 viewBox) ----
  INFANTRY:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M3 5.5L21 18.5M21 5.5L3 18.5"/>',
  MG:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M12 16V8.5M8.5 11.5L12 8l3.5 3.5M7 15.5h10"/>',
  AT:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M4.5 18L12 6.5L19.5 18"/>',
  RECON:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M3 18.5L21 5.5"/>',
  ENGINEER:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M7 16V9h10v7M12 9v7"/>',
  MEDIC:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M12 8v8M8 12h8" stroke-width="2.3"/>',
  IFV:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M3 5.5L21 18.5M21 5.5L3 18.5"/>' +
    '<rect x="6.5" y="9" width="11" height="6" rx="3"/>',
  MBT:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<rect x="5.5" y="8.5" width="13" height="7" rx="3.5"/>',
  TRUCK:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M6 12h12"/>' +
    '<circle cx="8" cy="14.7" r="1.4"/>' +
    '<circle cx="16" cy="14.7" r="1.4"/>',
  DIGGER:
    '<rect x="2.5" y="5" width="19" height="14" rx="1"/>' +
    '<path d="M6 15.5h7M8 15.5v-3l3-2.5 3.5 3 2-1.5"/>' +
    '<path d="M15.5 14l2.2 1.8"/>',
  DRONE:
    '<circle cx="6.5" cy="6.5" r="2.7"/>' +
    '<circle cx="17.5" cy="6.5" r="2.7"/>' +
    '<circle cx="6.5" cy="17.5" r="2.7"/>' +
    '<circle cx="17.5" cy="17.5" r="2.7"/>' +
    '<path d="M8.5 8.5l7 7M15.5 8.5l-7 7"/>' +
    '<rect x="10" y="10" width="4" height="4" rx="0.8" fill="currentColor" stroke="none"/>',

  // ---- Command & UI icons ----
  AUDIO_ON:
    '<path d="M4.5 9.5H8l4.5-3.8v12.6L8 14.5H4.5z"/>' +
    '<path d="M15.8 9.2a4.1 4.1 0 0 1 0 5.6"/>' +
    '<path d="M18.6 6.8a7.6 7.6 0 0 1 0 10.4"/>',
  AUDIO_OFF:
    '<path d="M4.5 9.5H8l4.5-3.8v12.6L8 14.5H4.5z"/>' +
    '<path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  PAUSE:
    '<rect x="6" y="5" width="4" height="14" rx="0.8" fill="currentColor" stroke="none"/>' +
    '<rect x="14" y="5" width="4" height="14" rx="0.8" fill="currentColor" stroke="none"/>',
  PLAY:
    '<polygon points="7,5 19,12 7,19" fill="currentColor" stroke="none"/>',
  SMOKE:
    '<circle cx="8" cy="14" r="3.4"/>' +
    '<circle cx="13" cy="11.5" r="4"/>' +
    '<circle cx="17" cy="14.5" r="2.8"/>' +
    '<path d="M5 17.5h14"/>',
  ARTILLERY:
    '<path d="M5 18.5h14"/>' +
    '<path d="M12 15.5L12 5.5"/>' +
    '<path d="M8.5 9L12 5.5L15.5 9"/>' +
    '<circle cx="12" cy="15.5" r="2" fill="currentColor" stroke="none"/>' +
    '<path d="M6.2 12.5L4 11M17.8 12.5L20 11"/>',
  WARNING:
    '<path d="M12 3.8L21 19.5H3z"/>' +
    '<path d="M12 9.5v4.5"/>' +
    '<circle cx="12" cy="16.8" r="1" fill="currentColor" stroke="none"/>',
  TARGET:
    '<circle cx="12" cy="12" r="7.5"/>' +
    '<circle cx="12" cy="12" r="3"/>' +
    '<path d="M12 2.5v3.2M12 18.3v3.2M2.5 12h3.2M18.3 12h3.2"/>',
  TROPHY:
    '<path d="M7.5 4.5h9v5a4.5 4.5 0 0 1-9 0z"/>' +
    '<path d="M7.5 6.5H4.5a2.5 2.5 0 0 0 2.5 3.5"/>' +
    '<path d="M16.5 6.5h3a2.5 2.5 0 0 1-2.5 3.5"/>' +
    '<path d="M12 14v4.5M8.5 19h7"/>',
  RADIO:
    '<rect x="5" y="9" width="14" height="10.5" rx="1.4"/>' +
    '<path d="M8 9L15.5 4.2"/>' +
    '<circle cx="9.2" cy="14.2" r="1.8"/>' +
    '<path d="M13.5 13h3.2M13.5 15.8h3.2"/>',
  FLAG:
    '<path d="M6 20V4.5"/>' +
    '<path d="M6 5h12l-2.5 4.2L18 13.5H6"/>',
  LOCK:
    '<rect x="5.5" y="11" width="13" height="9" rx="1.4"/>' +
    '<path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>' +
    '<circle cx="12" cy="15.5" r="1" fill="currentColor" stroke="none"/>',
  TRENCH:
    '<path d="M2.5 15.5h4.5V9.5h10v6h4.5"/>' +
    '<path d="M6.5 15.5h11" stroke-dasharray="2 2"/>' +
    '<path d="M4.5 12.2l1.8-2.7M19.5 12.2l-1.8-2.7"/>',
  COVER:
    '<path d="M12 3.5L19.5 6.5v5.8c0 4.2-3 7-7.5 8.4-4.5-1.4-7.5-4.2-7.5-8.4V6.5z"/>' +
    '<path d="M12 7v10M8.5 10.5L12 7l3.5 3.5"/>',
  SAVE:
    '<path d="M5 4.5h11.5L19.5 7.5V19.5H5z"/>' +
    '<path d="M8.5 4.5V9h6V4.5"/>' +
    '<rect x="8" y="13" width="8" height="6.5"/>',
  LOAD:
    '<path d="M3.5 6.5h6l2 2h9v10.5H3.5z"/>' +
    '<path d="M12 11.5v5M9.6 13.9L12 11.5l2.4 2.4"/>',
  SETTINGS:
    '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/>' +
    '<circle cx="15" cy="7" r="2"/>' +
    '<circle cx="9" cy="12" r="2"/>' +
    '<circle cx="17" cy="17" r="2"/>',
  CAMERA:
    '<rect x="3.5" y="7" width="12.5" height="10" rx="1.4"/>' +
    '<polygon points="16,10 21,7.5 21,16.5 16,14"/>',
  EYE:
    '<path d="M2.5 12s3.8-6 9.5-6 9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6z"/>' +
    '<circle cx="12" cy="12" r="2.6"/>',
  HELP:
    '<circle cx="12" cy="12" r="8.5"/>' +
    '<path d="M9.6 9.3a2.5 2.5 0 0 1 4.7 1c0 1.8-2.3 2.1-2.3 3.7"/>' +
    '<circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none"/>',
  PERF:
    '<path d="M3.5 15.5L7.5 11l3.5 3 4.5-6 5 5"/>' +
    '<path d="M3.5 19h17"/>',

  // ---- Tactical action & HUD icons ----
  MOVE:
    '<path d="M4.5 12h13"/>' +
    '<path d="M13 7l5.5 5L13 17"/>',
  ATTACK:
    '<path d="M5 19L19 5M14.5 5H19v4.5"/>' +
    '<path d="M5 5l6 6M13 13l6 6"/>',
  GARRISON:
    '<path d="M4 11.2L12 4.5l8 6.7"/>' +
    '<path d="M6.5 10.5V19h11v-8.5"/>' +
    '<rect x="10" y="13.5" width="4" height="5.5"/>',
  RETREAT:
    '<path d="M8.5 7L4 11.5L8.5 16"/>' +
    '<path d="M4.5 11.5H15a4 4 0 0 1 0 8h-3"/>',
  SUPPLY:
    '<path d="M4.5 8.5L12 4.5l7.5 4v7L12 19.5l-7.5-4z"/>' +
    '<path d="M4.5 8.5L12 12.5l7.5-4M12 12.5v7"/>',
  CLOSE:
    '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  MENU:
    '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
  STAR:
    '<polygon points="12,3.5 14.6,9.1 20.8,9.8 16.2,14 17.5,20 12,16.9 6.5,20 7.8,14 3.2,9.8 9.4,9.1" fill="currentColor" stroke="none"/>',
  CHECK:
    '<path d="M5 12.5l4.8 4.8L19 7.5" stroke-width="2.2"/>',
  CHEVRON_UP:
    '<polygon points="12,5 20,17 4,17" fill="currentColor" stroke="none"/>',
  SHIELD:
    '<path d="M12 3.5L19.5 6.5v5.8c0 4.2-3 7-7.5 8.4-4.5-1.4-7.5-4.2-7.5-8.4V6.5z"/>',
  DOT:
    '<circle cx="12" cy="12" r="3.4" fill="currentColor" stroke="none"/>',
  DOWNLOAD:
    '<path d="M12 4.5v10.5M7.8 11l4.2 4.2L16.2 11"/>' +
    '<path d="M5 19h14"/>',
  UPLOAD:
    '<path d="M12 15.5V5M7.8 9l4.2-4.2L16.2 9"/>' +
    '<path d="M5 19h14"/>',
  TRASH:
    '<path d="M5.5 7h13M9.5 4.5h5M7.5 7l.8 12h7.4l.8-12"/>',
  BOLT:
    '<polygon points="13.5,3 6,13 11.5,13 10.5,21 18,11 12.5,11" fill="currentColor" stroke="none"/>',
};

function sanitizeClass(raw?: string): string {
  if (!raw) return 'nato-icon';
  return `nato-icon ${raw.replace(/[^a-zA-Z0-9_\- ]/g, '').trim()}`.trim();
}

export function natoIcon(name: NatoIconName, className?: string): string {
  const body = ICON_BODY[name];
  const cls = sanitizeClass(className);
  return `<svg class="${cls}" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function unitKindToIcon(kind: UnitKind): NatoIconName {
  switch (kind) {
    case 'RIFLE_SQUAD':
      return 'INFANTRY';
    case 'MG_TEAM':
      return 'MG';
    case 'AT_TEAM':
      return 'AT';
    case 'RECON_TEAM':
      return 'RECON';
    case 'ENGINEER_TEAM':
      return 'ENGINEER';
    case 'MEDEVAC_TEAM':
      return 'MEDIC';
    case 'BRADLEY':
    case 'BMP3':
      return 'IFV';
    case 'LEOPARD_2A7V':
    case 'T90':
      return 'MBT';
    case 'SUPPLY_LORRY':
    case 'AMMO_TRUCK':
      return 'TRUCK';
    case 'DIGGER':
      return 'DIGGER';
  }
}

export function orderToIcon(order: SquadState['order'] | VehicleState['order']): NatoIconName {
  switch (order) {
    case 'MOVE':
      return 'MOVE';
    case 'ATTACK_MOVE':
      return 'ATTACK';
    case 'GARRISON':
      return 'GARRISON';
    case 'DIG':
      return 'DIGGER';
    case 'RESCUE':
      return 'MEDIC';
    case 'RETREAT':
    case 'RETURN_BASE':
      return 'RETREAT';
    case 'SUPPLY_ROUTE':
    case 'REARM_UNIT':
      return 'SUPPLY';
    default:
      return 'DOT';
  }
}
