import { getTranslations } from '../i18n/translations';
import type {
  AfterActionReport,
  CommanderPersonality,
  Difficulty,
  Faction,
  GameMode,
  Language,
  SaveGamePayload,
  TimelineSample,
} from '../sim/types';
import type { QualityPreset } from '../view/api';
import { natoIcon } from './natoIcons';

export type ActiveModal = 'NONE' | 'MAIN_MENU' | 'SAVE_LOAD' | 'AAR' | 'HELP';
export type AarTab = 'battle' | 'general' | 'men';

export interface SaveSlotMeta {
  slot: number;
  label: string;
  savedAtIso: string;
  tick: number;
  timeSec: number;
  mode: GameMode;
  difficulty: Difficulty;
  exists: boolean;
}

export interface MenuAndModalsState {
  activeModal: ActiveModal;
  aarTab: AarTab;
  lang: Language;
  hasActiveMatch: boolean;
  mode: GameMode;
  difficulty: Difficulty;
  personality: CommanderPersonality;
  qualityPreset: QualityPreset;
  playerFaction: Faction;
  winner: Faction | null;
  saveSlots: SaveSlotMeta[];
  storageAvailable: boolean;
  modalNotice: string | null;
  aar: AfterActionReport | null;
}

export interface MenuAndModalsCallbacks {
  onChangeLang: (lang: Language) => void;
  onChangeMenuConfig: (cfg: { mode?: GameMode; difficulty?: Difficulty; personality?: CommanderPersonality }) => void;
  onChangeQuality: (preset: QualityPreset) => void;
  onStartBootcamp: () => void;
  onStartMatch: () => void;
  onResumeMatch: () => void;
  onOpenSaveLoad: () => void;
  onOpenAar: (tab?: AarTab) => void;
  onChangeAarTab: (tab: AarTab) => void;
  onCloseModal: () => void;
  onSaveSlot: (slot: number) => void;
  onLoadSlot: (slot: number) => void;
  onDeleteSlot: (slot: number) => void;
  onExportJson: () => void;
  onImportJson: (payload: SaveGamePayload) => void;
  onImportError: () => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function buildTimelineSvg(timeline: TimelineSample[], lang: Language): string {
  const t = getTranslations(lang);
  const w = 740;
  const h = 190;
  const padL = 42;
  const padR = 42;
  const padT = 18;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const baseSamples: TimelineSample[] =
    timeline.length > 0
      ? timeline
      : [
          { timeSec: 0, westTickets: 400, eastTickets: 400, westAlive: 28, eastAlive: 28 },
          { timeSec: 60, westTickets: 400, eastTickets: 400, westAlive: 28, eastAlive: 28 },
        ];
  const firstSample = baseSamples[0];
  const lastSample = baseSamples[baseSamples.length - 1];
  const samples =
    baseSamples.length === 1 || lastSample.timeSec <= firstSample.timeSec
      ? [firstSample, { ...lastSample, timeSec: firstSample.timeSec + 10 }]
      : baseSamples;

  const maxT = Math.max(10, samples[samples.length - 1].timeSec);
  const rawMaxTickets = Math.max(
    100,
    ...samples.map((s) => Math.max(s.westTickets, s.eastTickets))
  );
  const maxTickets = Math.ceil((rawMaxTickets * 1.15) / 50) * 50;
  const rawMaxAlive = Math.max(
    10,
    ...samples.map((s) => Math.max(s.westAlive, s.eastAlive))
  );
  const maxAlive = Math.ceil((rawMaxAlive * 1.18) / 5) * 5;

  const px = (sec: number) => padL + (sec / maxT) * plotW;
  const pyTicket = (val: number) => padT + plotH - (val / maxTickets) * plotH;
  const pyAlive = (val: number) => padT + plotH - (val / maxAlive) * plotH;

  const pathFor = (fn: (s: TimelineSample) => string) =>
    samples.map((s, idx) => `${idx === 0 ? 'M' : 'L'}${fn(s)}`).join(' ');

  const westT = pathFor((s) => `${px(s.timeSec).toFixed(1)},${pyTicket(s.westTickets).toFixed(1)}`);
  const eastT = pathFor((s) => `${px(s.timeSec).toFixed(1)},${pyTicket(s.eastTickets).toFixed(1)}`);
  const westA = pathFor((s) => `${px(s.timeSec).toFixed(1)},${pyAlive(s.westAlive).toFixed(1)}`);
  const eastA = pathFor((s) => `${px(s.timeSec).toFixed(1)},${pyAlive(s.eastAlive).toFixed(1)}`);

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      const tVal = Math.round(maxTickets * f);
      const aVal = Math.round(maxAlive * f);
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="rgba(154,178,198,0.14)" />
        <text x="${padL - 6}" y="${Number(y) + 3}" fill="#728292" font-size="9" text-anchor="end" font-family="ui-monospace, monospace">${tVal}</text>
        <text x="${w - padR + 6}" y="${Number(y) + 3}" fill="#728292" font-size="9" text-anchor="start" font-family="ui-monospace, monospace">${aVal}</text>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="${escapeHtml(t.aar.timelineTitle)}">
      ${gridLines}
      <path d="${westT}" fill="none" stroke="#4da3ff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      <path d="${eastT}" fill="none" stroke="#df5b4e" stroke-width="2.4" stroke-dasharray="9 5" stroke-linecap="round" stroke-linejoin="round" />
      <path d="${westA}" fill="none" stroke="#93c7ff" stroke-width="1.6" stroke-dasharray="4 3" stroke-linecap="round" />
      <path d="${eastA}" fill="none" stroke="#ff9f95" stroke-width="1.6" stroke-dasharray="2 4" stroke-linecap="round" />
      <text x="${padL}" y="11" fill="#a7b4c2" font-size="9.5" font-family="ui-monospace, monospace">${escapeHtml(t.aar.ticketsAxis)}</text>
      <text x="${w - padR}" y="11" fill="#a7b4c2" font-size="9.5" text-anchor="end" font-family="ui-monospace, monospace">${escapeHtml(t.aar.aliveAxis)} (- -)</text>
      <text x="${padL}" y="${h - 7}" fill="#728292" font-size="9" font-family="ui-monospace, monospace">00:00</text>
      <text x="${w / 2}" y="${h - 7}" fill="#728292" font-size="9" text-anchor="middle" font-family="ui-monospace, monospace">${formatClock(maxT / 2)}</text>
      <text x="${w - padR}" y="${h - 7}" fill="#728292" font-size="9" text-anchor="end" font-family="ui-monospace, monospace">${formatClock(maxT)}</text>
    </svg>
  `;
}

export class MenuAndModals {
  private root: HTMLElement;
  private callbacks: MenuAndModalsCallbacks;
  private fileInput: HTMLInputElement;
  private lastKey = '';

  constructor(root: HTMLElement, callbacks: MenuAndModalsCallbacks) {
    this.root = root;
    this.callbacks = callbacks;

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = '.json,application/json';
    this.fileInput.style.display = 'none';
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result)) as SaveGamePayload;
          if (!parsed || typeof parsed !== 'object' || !parsed.config || !Array.isArray(parsed.heights)) {
            this.callbacks.onImportError();
            return;
          }
          this.callbacks.onImportJson(parsed);
        } catch {
          this.callbacks.onImportError();
        }
      };
      reader.readAsText(file);
      this.fileInput.value = '';
    });
    document.body.appendChild(this.fileInput);
  }

  public render(state: MenuAndModalsState): void {
    const key = JSON.stringify({
      activeModal: state.activeModal,
      aarTab: state.aarTab,
      lang: state.lang,
      hasActiveMatch: state.hasActiveMatch,
      mode: state.mode,
      difficulty: state.difficulty,
      personality: state.personality,
      qualityPreset: state.qualityPreset,
      winner: state.winner,
      storageAvailable: state.storageAvailable,
      modalNotice: state.modalNotice,
      slots: state.saveSlots,
      aarTick: state.aar?.durationSec,
      aarLogLen: state.aar?.commanderLog.length,
      aarRosterLen: state.aar?.roster.length,
    });

    if (key === this.lastKey) return;
    this.lastKey = key;

    if (state.activeModal === 'NONE') {
      if (state.winner) {
        this.root.innerHTML = this.renderVictoryBanner(state);
        this.bindVictoryBanner();
      } else {
        this.root.innerHTML = '';
      }
      return;
    }

    switch (state.activeModal) {
      case 'MAIN_MENU':
        this.root.innerHTML = this.renderMainMenu(state);
        this.bindMainMenu();
        break;
      case 'SAVE_LOAD':
        this.root.innerHTML = this.renderSaveLoad(state);
        this.bindSaveLoad();
        break;
      case 'AAR':
        this.root.innerHTML = this.renderAar(state);
        this.bindAar();
        break;
      case 'HELP':
        this.root.innerHTML = this.renderHelp(state);
        this.bindHelp();
        break;
    }
  }

  private renderMainMenu(state: MenuAndModalsState): string {
    const t = getTranslations(state.lang);
    const diffs: Difficulty[] = ['BEGINNER', 'EASY', 'NORMAL', 'HARD', 'BRUTAL'];
    const modes: GameMode[] = ['SKIRMISH', 'SANDBOX'];
    const pers: CommanderPersonality[] = ['ECHELON', 'SPEARHEAD'];
    const qualities: QualityPreset[] = ['AAA', 'STANDARD', 'KOMPAKT'];
    const qualityLabels: Record<QualityPreset, string> =
      state.lang === 'de'
        ? { AAA: 'AAA (Hoch)', STANDARD: 'Standard', KOMPAKT: 'Kompakt' }
        : { AAA: 'AAA (High)', STANDARD: 'Standard', KOMPAKT: 'Compact' };
    const qualityDescs: Record<QualityPreset, string> =
      state.lang === 'de'
        ? {
            AAA: 'GTAO · HDR-Bloom · 4K-Schatten · AgX (Apple Silicon / GPU)',
            STANDARD: 'HDR-Bloom · 2K-Schatten · AgX · Flotte Mittelklasse-Grafik',
            KOMPAKT: 'Direkt-Render · 1K-Schatten · Maximale Kompatibilität / E2E',
          }
        : {
            AAA: 'GTAO · HDR Bloom · 4K Shadows · AgX (Apple Silicon / GPU)',
            STANDARD: 'HDR Bloom · 2K Shadows · AgX · Balanced mid-tier visuals',
            KOMPAKT: 'Direct render · 1K Shadows · Max compatibility / E2E',
          };
    const qualityHeading = state.lang === 'de' ? 'Grafik-Qualität' : 'Graphics Quality';
    const startLabel = state.mode === 'SANDBOX' ? t.menu.startSandbox : t.menu.startSkirmish;

    return `
      <div class="menu-overlay" data-testid="main-menu">
        <div class="menu-card">
          <div class="menu-header">
            <div class="menu-brand">
              <div class="menu-kicker">${natoIcon('SHIELD', 'kicker-ico')}<span>OSTKAMM SECTOR · APP-6</span></div>
              <h1 class="menu-title">${escapeHtml(t.appTitle)}</h1>
              <div class="menu-sub">${escapeHtml(t.appSubtitle)}</div>
            </div>
            <div class="btn-group">
              <button type="button" data-action="lang" data-lang="de" class="${state.lang === 'de' ? 'active' : ''}">DE</button>
              <button type="button" data-action="lang" data-lang="en" class="${state.lang === 'en' ? 'active' : ''}">EN</button>
            </div>
          </div>

          <div class="menu-actions-hero">
            <button type="button" class="bootcamp-btn icon-label-btn" data-action="start-bootcamp" data-testid="start-bootcamp-btn">
              ${natoIcon('TARGET', 'btn-ico')}<span>${escapeHtml(t.menu.startBootcamp)}</span>
            </button>
            <div class="menu-actions">
              <button type="button" class="primary icon-label-btn" data-action="start" data-testid="start-skirmish-btn">
                ${natoIcon('PLAY', 'btn-ico')}<span>${escapeHtml(startLabel)}</span>
              </button>
              <button type="button" class="icon-label-btn" data-action="open-load" data-testid="menu-load-btn">
                ${natoIcon('LOAD', 'btn-ico')}<span>${escapeHtml(t.menu.loadSave)}</span>
              </button>
              ${
                state.hasActiveMatch
                  ? `<button type="button" class="icon-label-btn" data-action="resume">${natoIcon('CHECK', 'btn-ico')}<span>${escapeHtml(t.menu.resumeMatch)}</span></button>`
                  : ''
              }
            </div>
          </div>

          <div class="menu-field">
            <span class="menu-field-label">${escapeHtml(t.menu.mode)}</span>
            <div class="menu-options">
              ${modes
                .map(
                  (m) => `<button type="button" data-action="mode" data-mode="${m}" class="${state.mode === m ? 'active' : ''}">${escapeHtml(t.menu.modes[m])}</button>`
                )
                .join('')}
            </div>
            <div class="menu-field-desc">${escapeHtml(t.menu.modeDesc[state.mode === 'TUTORIAL' ? 'SKIRMISH' : state.mode])}</div>
          </div>

          <div class="menu-field">
            <span class="menu-field-label">${escapeHtml(t.menu.difficulty)}</span>
            <div class="menu-options five">
              ${diffs
                .map(
                  (d) => `<button type="button" data-action="diff" data-diff="${d}" data-testid="diff-btn-${d}" class="${state.difficulty === d ? 'active' : ''}">${escapeHtml(t.menu.difficulties[d])}</button>`
                )
                .join('')}
            </div>
            <div class="menu-field-desc" data-testid="menu-diff-desc">${escapeHtml(t.menu.difficultyDesc[state.difficulty])}</div>
          </div>

          <div class="menu-field">
            <span class="menu-field-label">${escapeHtml(t.menu.personality)}</span>
            <div class="menu-options">
              ${pers
                .map(
                  (p) => `<button type="button" data-action="pers" data-pers="${p}" class="${state.personality === p ? 'active' : ''}">${escapeHtml(t.menu.personalities[p])}</button>`
                )
                .join('')}
            </div>
            <div class="menu-field-desc">${escapeHtml(t.menu.personalityDesc[state.personality])}</div>
          </div>

          <div class="menu-field">
            <span class="menu-field-label">${escapeHtml(qualityHeading)}</span>
            <div class="menu-options three">
              ${qualities
                .map(
                  (q) => `<button type="button" data-action="quality" data-quality="${q}" data-testid="quality-btn-${q}" class="${state.qualityPreset === q ? 'active' : ''}">${escapeHtml(qualityLabels[q])}</button>`
                )
                .join('')}
            </div>
            <div class="menu-field-desc" data-testid="menu-quality-desc">${escapeHtml(qualityDescs[state.qualityPreset])}</div>
          </div>

          <div class="menu-guide">
            <span class="menu-field-label">${escapeHtml(t.menu.macGuideTitle)}</span>
            ${t.menu.macGuideItems
              .map(
                (item) => `<div class="guide-row"><span class="guide-key">${escapeHtml(item.key)}</span><span class="guide-desc">${escapeHtml(item.desc)}</span></div>`
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  private renderSaveLoad(state: MenuAndModalsState): string {
    const t = getTranslations(state.lang);

    return `
      <div class="modal-backdrop" data-action="backdrop">
        <div class="modal-card" data-testid="saveload-modal">
          <div class="modal-head">
            <h2 class="modal-title-row">${natoIcon('SAVE', 'modal-head-ico')}<span>${escapeHtml(t.saveLoad.title)}</span></h2>
            <button type="button" class="icon-label-btn" data-action="close">${natoIcon('CLOSE', 'btn-ico')}<span>${escapeHtml(t.saveLoad.close)}</span></button>
          </div>
          <div class="modal-body">
            ${
              !state.storageAvailable
                ? `<div class="notice-box icon-label-row">${natoIcon('WARNING', 'btn-ico')}<span>${escapeHtml(t.saveLoad.storageUnavailable)}</span></div>`
                : ''
            }
            ${
              state.modalNotice
                ? `<div class="notice-box">${escapeHtml(state.modalNotice)}</div>`
                : ''
            }
            ${state.saveSlots
              .map((slot) => {
                const info = slot.exists
                  ? `${escapeHtml(slot.label)} · ${t.menu.modes[slot.mode]} · ${t.menu.difficulties[slot.difficulty]} · ${t.saveLoad.tickLabel} ${slot.tick} (${formatClock(slot.timeSec)})`
                  : t.saveLoad.emptySlot;
                return `
                  <div class="save-slot">
                    <div class="save-slot-info">
                      <strong>${escapeHtml(t.saveLoad.slotPrefix)} ${slot.slot}</strong>
                      <span class="save-slot-meta">${info}</span>
                    </div>
                    <div class="btn-group">
                      <button type="button" class="icon-label-btn" data-action="save-slot" data-slot="${slot.slot}" ${!state.storageAvailable ? 'disabled' : ''}>${natoIcon('SAVE', 'btn-ico')}<span>${escapeHtml(t.saveLoad.save)}</span></button>
                      <button type="button" class="icon-label-btn" data-action="load-slot" data-slot="${slot.slot}" ${!slot.exists || !state.storageAvailable ? 'disabled' : ''}>${natoIcon('LOAD', 'btn-ico')}<span>${escapeHtml(t.saveLoad.load)}</span></button>
                      <button type="button" class="danger icon-label-btn" data-action="delete-slot" data-slot="${slot.slot}" ${!slot.exists || !state.storageAvailable ? 'disabled' : ''}>${natoIcon('TRASH', 'btn-ico')}<span>${escapeHtml(t.saveLoad.delete)}</span></button>
                    </div>
                  </div>
                `;
              })
              .join('')}
            <div style="display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border-subtle);padding-top:10px">
              <button type="button" class="icon-label-btn" data-action="export-json" data-testid="export-json-btn">${natoIcon('DOWNLOAD', 'btn-ico')}<span>${escapeHtml(t.saveLoad.exportJson)}</span></button>
              <button type="button" class="primary icon-label-btn" data-action="import-json" data-testid="import-json-btn">${natoIcon('UPLOAD', 'btn-ico')}<span>${escapeHtml(t.saveLoad.importJson)}</span></button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderAar(state: MenuAndModalsState): string {
    const t = getTranslations(state.lang);
    const aar = state.aar;
    const isVictory = aar?.winner === state.playerFaction;
    const statusText = aar?.winner
      ? isVictory
        ? t.aar.victory
        : t.aar.defeat
      : t.aar.ongoing;
    const reasonText = aar ? (state.lang === 'de' ? aar.reasonDe : aar.reasonEn) : '';

    let bodyHtml = '';
    if (aar && state.aarTab === 'battle') {
      const w = aar.stats.west;
      const e = aar.stats.east;
      const rows: Array<[string, number, number]> = [
        [t.aar.statsLabels.tickets, Math.round(w.tickets), Math.round(e.tickets)],
        [t.aar.statsLabels.kills, w.kills, e.kills],
        [t.aar.statsLabels.losses, w.losses, e.losses],
        [t.aar.statsLabels.rescues, w.rescues, e.rescues],
        [t.aar.statsLabels.vehiclesLost, w.vehiclesLost, e.vehiclesLost],
        [t.aar.statsLabels.flagsHeld, w.flagsHeld, e.flagsHeld],
        [t.aar.statsLabels.supplyDelivered, Math.round(w.supplyDelivered), Math.round(e.supplyDelivered)],
      ];
      bodyHtml = `
        <div class="aar-chart-wrap">
          <div class="sub-label" style="margin-bottom:4px">${escapeHtml(t.aar.timelineTitle)}</div>
          ${buildTimelineSvg(aar.timeline, state.lang)}
        </div>
        <table class="aar-table">
          <thead>
            <tr>
              <th>${escapeHtml(t.aar.metric)}</th>
              <th class="num" style="color:#8ec4ff">${escapeHtml(t.factions.WEST)}</th>
              <th class="num" style="color:#ff9489">${escapeHtml(t.factions.EAST)}</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                ([lbl, wv, ev]) => `<tr><td>${escapeHtml(lbl)}</td><td class="num">${wv}</td><td class="num">${ev}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>
      `;
    } else if (aar && state.aarTab === 'general') {
      bodyHtml =
        aar.commanderLog.length === 0
          ? `<div class="notice-box">${escapeHtml(t.aar.generalEmpty)}</div>`
          : `<div class="log-list">
              ${aar.commanderLog
                .slice()
                .reverse()
                .map(
                  (entry) => `
                  <div class="log-entry">
                    <span class="tabular" style="color:var(--text-muted)">${formatClock(entry.timeSec)}</span>
                    <span class="badge ${entry.faction === 'WEST' ? 'badge-west' : 'badge-east'}">${escapeHtml(t.factions[entry.faction])}</span>
                    <span>${escapeHtml(state.lang === 'de' ? entry.messageDe : entry.messageEn)}</span>
                  </div>
                `
                )
                .join('')}
            </div>`;
    } else if (aar && state.aarTab === 'men') {
      bodyHtml = `
        <table class="aar-table">
          <thead>
            <tr>
              <th>${escapeHtml(t.aar.rosterCols.name)}</th>
              <th>${escapeHtml(t.aar.rosterCols.faction)}</th>
              <th>${escapeHtml(t.aar.rosterCols.role)}</th>
              <th>${escapeHtml(t.aar.rosterCols.rank)}</th>
              <th class="num">${escapeHtml(t.aar.rosterCols.kills)}</th>
              <th class="num">${escapeHtml(t.aar.rosterCols.rescues)}</th>
              <th>${escapeHtml(t.aar.rosterCols.status)}</th>
            </tr>
          </thead>
          <tbody>
            ${aar.roster
              .map((m) => {
                const rankLabel = t.ranks[Math.max(0, Math.min(4, m.rank))];
                const statusBadge =
                  m.status === 'KIA'
                    ? 'badge-danger'
                    : m.status === 'RESCUED'
                    ? 'badge-rescue'
                    : 'badge-stage';
                return `
                  <tr>
                    <td><strong>${escapeHtml(m.name)}</strong></td>
                    <td><span class="badge ${m.faction === 'WEST' ? 'badge-west' : 'badge-east'}">${escapeHtml(t.factions[m.faction])}</span></td>
                    <td>${escapeHtml(t.roles[m.role])}</td>
                    <td class="tabular">${escapeHtml(rankLabel)}</td>
                    <td class="num">${m.kills}</td>
                    <td class="num">${m.rescues}</td>
                    <td><span class="badge ${statusBadge}">${escapeHtml(t.aar.statusLabels[m.status])}</span></td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `;
    }

    return `
      <div class="modal-backdrop" data-action="backdrop">
        <div class="modal-card wide" data-testid="aar-modal">
          <div class="modal-head">
            <div style="display:flex;align-items:center;gap:10px">
              <h2 class="modal-title-row">${natoIcon('PERF', 'modal-head-ico')}<span>${escapeHtml(t.aar.title)}</span></h2>
              <span class="badge ${aar?.winner ? (isVictory ? 'badge-rescue' : 'badge-danger') : 'badge-alert'}">
                ${natoIcon(aar?.winner ? (isVictory ? 'TROPHY' : 'WARNING') : 'RADIO', 'badge-ico')}${escapeHtml(statusText)}
              </span>
              <span class="tabular" style="color:var(--text-muted);font-size:11px">${aar ? formatClock(aar.durationSec) : '00:00'}</span>
            </div>
            <div class="btn-group">
              ${aar?.winner ? `<button type="button" class="primary icon-label-btn" data-action="new-skirmish">${natoIcon('PLAY', 'btn-ico')}<span>${escapeHtml(t.aar.newSkirmish)}</span></button>` : ''}
              <button type="button" class="icon-label-btn" data-action="close">${natoIcon('CLOSE', 'btn-ico')}<span>${escapeHtml(t.aar.close)}</span></button>
            </div>
          </div>
          ${reasonText ? `<div class="hint-line">${escapeHtml(reasonText)}</div>` : ''}
          <div class="aar-tabs">
            <button type="button" data-action="aar-tab" data-tab="battle" class="icon-label-btn ${state.aarTab === 'battle' ? 'active' : ''}">${natoIcon('TARGET', 'btn-ico')}<span>${escapeHtml(t.aar.tabs.battle)}</span></button>
            <button type="button" data-action="aar-tab" data-tab="general" class="icon-label-btn ${state.aarTab === 'general' ? 'active' : ''}">${natoIcon('RADIO', 'btn-ico')}<span>${escapeHtml(t.aar.tabs.general)}</span></button>
            <button type="button" data-action="aar-tab" data-tab="men" class="icon-label-btn ${state.aarTab === 'men' ? 'active' : ''}">${natoIcon('INFANTRY', 'btn-ico')}<span>${escapeHtml(t.aar.tabs.men)}</span></button>
          </div>
          <div class="modal-body">${bodyHtml}</div>
        </div>
      </div>
    `;
  }

  private renderHelp(state: MenuAndModalsState): string {
    const t = getTranslations(state.lang);
    return `
      <div class="modal-backdrop" data-action="backdrop">
        <div class="modal-card" data-testid="help-modal">
          <div class="modal-head">
            <h2 class="modal-title-row">${natoIcon('HELP', 'modal-head-ico')}<span>${escapeHtml(t.help.title)}</span></h2>
            <button type="button" class="icon-label-btn" data-action="close">${natoIcon('CLOSE', 'btn-ico')}<span>${escapeHtml(t.help.close)}</span></button>
          </div>
          <div class="modal-body">
            ${t.help.sections
              .map(
                (sec) => `
                <div class="menu-field" style="gap:6px">
                  <span class="menu-field-label">${escapeHtml(sec.heading)}</span>
                  ${sec.rows
                    .map(
                      (row) => `<div class="guide-row" style="padding:4px 0;border-bottom:1px solid rgba(154,178,198,0.1)"><span class="guide-key">${escapeHtml(row.key)}</span><span class="guide-desc">${escapeHtml(row.desc)}</span></div>`
                    )
                    .join('')}
                </div>
              `
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  private renderVictoryBanner(state: MenuAndModalsState): string {
    const t = getTranslations(state.lang);
    const won = state.winner === state.playerFaction;
    const reason = state.aar ? (state.lang === 'de' ? state.aar.reasonDe : state.aar.reasonEn) : '';
    return `
      <div class="victory-banner ${won ? '' : 'defeat'}" data-testid="victory-banner">
        <h2 class="victory-title">${natoIcon(won ? 'TROPHY' : 'WARNING', 'victory-ico')}<span>${escapeHtml(won ? t.aar.victory : t.aar.defeat)}</span></h2>
        ${reason ? `<p>${escapeHtml(reason)}</p>` : ''}
        <div class="btn-group">
          <button type="button" class="primary icon-label-btn" data-action="open-aar">${natoIcon('PERF', 'btn-ico')}<span>${escapeHtml(t.aar.openAnalyse)}</span></button>
          <button type="button" class="icon-label-btn" data-action="new-skirmish">${natoIcon('PLAY', 'btn-ico')}<span>${escapeHtml(t.aar.newSkirmish)}</span></button>
        </div>
      </div>
    `;
  }

  private bindMainMenu(): void {
    this.root.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'lang') {
          this.callbacks.onChangeLang(btn.dataset.lang as Language);
        } else if (action === 'mode') {
          this.callbacks.onChangeMenuConfig({ mode: btn.dataset.mode as GameMode });
        } else if (action === 'diff') {
          this.callbacks.onChangeMenuConfig({ difficulty: btn.dataset.diff as Difficulty });
        } else if (action === 'pers') {
          this.callbacks.onChangeMenuConfig({ personality: btn.dataset.pers as CommanderPersonality });
        } else if (action === 'quality') {
          this.callbacks.onChangeQuality(btn.dataset.quality as QualityPreset);
        } else if (action === 'start-bootcamp') {
          this.callbacks.onStartBootcamp();
        } else if (action === 'start') {
          this.callbacks.onStartMatch();
        } else if (action === 'open-load') {
          this.callbacks.onOpenSaveLoad();
        } else if (action === 'resume') {
          this.callbacks.onResumeMatch();
        }
      });
    });
  }

  private bindSaveLoad(): void {
    const backdrop = this.root.querySelector('[data-action="backdrop"]');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) this.callbacks.onCloseModal();
    });

    this.root.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'close') this.callbacks.onCloseModal();
        else if (action === 'save-slot') this.callbacks.onSaveSlot(Number(btn.dataset.slot));
        else if (action === 'load-slot') this.callbacks.onLoadSlot(Number(btn.dataset.slot));
        else if (action === 'delete-slot') this.callbacks.onDeleteSlot(Number(btn.dataset.slot));
        else if (action === 'export-json') this.callbacks.onExportJson();
        else if (action === 'import-json') this.fileInput.click();
      });
    });
  }

  private bindAar(): void {
    const backdrop = this.root.querySelector('[data-action="backdrop"]');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) this.callbacks.onCloseModal();
    });

    this.root.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'close') this.callbacks.onCloseModal();
        else if (action === 'aar-tab') this.callbacks.onChangeAarTab(btn.dataset.tab as AarTab);
        else if (action === 'new-skirmish') this.callbacks.onStartMatch();
      });
    });
  }

  private bindHelp(): void {
    const backdrop = this.root.querySelector('[data-action="backdrop"]');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) this.callbacks.onCloseModal();
    });
    this.root.querySelector('button[data-action="close"]')?.addEventListener('click', () => {
      this.callbacks.onCloseModal();
    });
  }

  private bindVictoryBanner(): void {
    this.root.querySelector('button[data-action="open-aar"]')?.addEventListener('click', () => {
      this.callbacks.onOpenAar('battle');
    });
    this.root.querySelector('button[data-action="new-skirmish"]')?.addEventListener('click', () => {
      this.callbacks.onStartMatch();
    });
  }

  public dispose(): void {
    this.fileInput.remove();
  }
}
