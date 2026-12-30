import { getTranslations } from '../i18n/translations';
import { natoIcon } from './natoIcons';
import type { Language, RenderSnapshot, Vec2 } from '../sim/types';
import type { TutorialBeacon } from '../view/api';

export interface TutorialCallbacks {
  onFocusTarget: () => void;
  onSkipStep: () => void;
  onExit: () => void;
  onStartBeginnerMatch: () => void;
}

export interface TutorialDebugState {
  active: boolean;
  step: number; // 0..5 during steps, 6 when completed
  stepNumber: number; // 1..6 human display
  completed: boolean;
  skippedSteps: number[];
  goals: [boolean, boolean];
  flags: {
    cameraMoved: boolean;
    rifleSquadSelected: boolean;
    orderGiven: boolean;
    orderGivenNearFlagB: boolean;
    pauseToggled: boolean;
    coverLensToggled: boolean;
    garrisonOrdered: boolean;
    floorViewToggled: boolean;
    trenchToolOpened: boolean;
    trenchCarved: boolean;
    reconSelected: boolean;
    fpvLaunched: boolean;
  };
}

const TOTAL_STEPS = 6;
const AUTO_ADVANCE_MS = 950;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getFlagB(snapshot: RenderSnapshot): Vec2 {
  const b = snapshot.flags.find((f) => f.id === 'B');
  return b ? { x: b.x, z: b.z } : { x: 192, z: 192 };
}

function getNearestIntactBuildingToFlagB(snapshot: RenderSnapshot): { x: number; z: number; radius: number } {
  const flagB = getFlagB(snapshot);
  let best: { x: number; z: number; radius: number; dist: number } | null = null;
  for (const wb of snapshot.worldBuildings) {
    if (wb.collapsed) continue;
    const dist = Math.hypot(wb.x - flagB.x, wb.z - flagB.z);
    if (!best || dist < best.dist) {
      best = {
        x: wb.x,
        z: wb.z,
        radius: Math.max(wb.width, wb.depth) * 0.65 + 4,
        dist,
      };
    }
  }
  return best ?? { x: flagB.x - 18, z: flagB.z - 10, radius: 10 };
}

export class TutorialController {
  private container: HTMLElement;
  private callbacks: TutorialCallbacks;

  private active = false;
  private step = 0; // 0..5
  private completed = false;
  private skippedSteps: number[] = [];
  private cameraAnchor: Vec2 | null = null;
  private cameraAnchorSettled = false;
  private cameraArmAtMs = 0;
  private advanceAtMs: number | null = null;
  private lastRenderKey = '';

  private flags = {
    cameraMoved: false,
    rifleSquadSelected: false,
    orderGiven: false,
    orderGivenNearFlagB: false,
    pauseToggled: false,
    coverLensToggled: false,
    garrisonOrdered: false,
    floorViewToggled: false,
    trenchToolOpened: false,
    trenchCarved: false,
    reconSelected: false,
    fpvLaunched: false,
  };

  constructor(container: HTMLElement, callbacks: TutorialCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public start(initialCameraTarget: Vec2): void {
    this.active = true;
    this.step = 0;
    this.completed = false;
    this.skippedSteps = [];
    this.cameraAnchor = { x: initialCameraTarget.x, z: initialCameraTarget.z };
    this.cameraAnchorSettled = false;
    this.cameraArmAtMs = performance.now() + 1200;
    this.advanceAtMs = null;
    this.flags = {
      cameraMoved: false,
      rifleSquadSelected: false,
      orderGiven: false,
      orderGivenNearFlagB: false,
      pauseToggled: false,
      coverLensToggled: false,
      garrisonOrdered: false,
      floorViewToggled: false,
      trenchToolOpened: false,
      trenchCarved: false,
      reconSelected: false,
      fpvLaunched: false,
    };
    this.lastRenderKey = '';
  }

  public stop(): void {
    this.active = false;
    this.completed = false;
    this.advanceAtMs = null;
    this.cameraAnchor = null;
    this.container.innerHTML = '';
    this.container.hidden = true;
    this.lastRenderKey = '';
  }

  public isActive(): boolean {
    return this.active;
  }

  public isCompleted(): boolean {
    return this.completed;
  }

  public getStep(): number {
    return this.step;
  }

  public markCameraMoved(): void {
    if (!this.active) return;
    this.flags.cameraMoved = true;
  }

  public markRifleSquadSelected(): void {
    if (!this.active) return;
    this.flags.rifleSquadSelected = true;
  }

  public markOrderIssued(x: number, z: number, flagB: Vec2): void {
    if (!this.active) return;
    this.flags.orderGiven = true;
    if (Math.hypot(x - flagB.x, z - flagB.z) <= 55) {
      this.flags.orderGivenNearFlagB = true;
    }
  }

  public markPauseToggled(): void {
    if (!this.active) return;
    this.flags.pauseToggled = true;
  }

  public markCoverLensToggled(): void {
    if (!this.active) return;
    this.flags.coverLensToggled = true;
  }

  public markGarrisonOrdered(): void {
    if (!this.active) return;
    this.flags.garrisonOrdered = true;
  }

  public markFloorViewToggled(): void {
    if (!this.active) return;
    this.flags.floorViewToggled = true;
  }

  public markTrenchToolOpened(): void {
    if (!this.active) return;
    this.flags.trenchToolOpened = true;
  }

  public markTrenchCarved(): void {
    if (!this.active) return;
    this.flags.trenchToolOpened = true;
    this.flags.trenchCarved = true;
  }

  public markReconSelected(): void {
    if (!this.active) return;
    this.flags.reconSelected = true;
  }

  public markFpvLaunched(): void {
    if (!this.active) return;
    this.flags.reconSelected = true;
    this.flags.fpvLaunched = true;
    if (this.step === 5) {
      // Complete Bootcamp immediately so the celebratory card greets the player on Esc
      this.completed = true;
      this.step = TOTAL_STEPS;
      this.advanceAtMs = null;
    }
  }

  public skipStep(): void {
    if (!this.active || this.completed) return;
    if (!this.skippedSteps.includes(this.step)) {
      this.skippedSteps.push(this.step);
    }
    this.advanceStep();
  }

  private advanceStep(): void {
    this.advanceAtMs = null;
    if (this.step + 1 >= TOTAL_STEPS) {
      this.step = TOTAL_STEPS;
      this.completed = true;
    } else {
      this.step += 1;
    }
    this.lastRenderKey = '';
  }

  private getGoalsForStep(step: number): [boolean, boolean] {
    switch (step) {
      case 0:
        return [this.flags.cameraMoved, this.flags.rifleSquadSelected];
      case 1:
        return [this.flags.orderGiven, this.flags.orderGivenNearFlagB];
      case 2:
        return [this.flags.pauseToggled, this.flags.coverLensToggled];
      case 3:
        return [this.flags.garrisonOrdered, this.flags.floorViewToggled];
      case 4:
        return [this.flags.trenchToolOpened, this.flags.trenchCarved];
      case 5:
        return [this.flags.reconSelected, this.flags.fpvLaunched];
      default:
        return [true, true];
    }
  }

  public update(
    snapshot: RenderSnapshot,
    cameraTarget: Vec2,
    selectedSquadIds: Set<number>,
    nowMs: number
  ): void {
    if (!this.active || this.completed) return;

    // Step 1: check camera panning >10m (wait until initial focus lerp settles first)
    if (this.cameraAnchor && !this.flags.cameraMoved) {
      const dist = Math.hypot(cameraTarget.x - this.cameraAnchor.x, cameraTarget.z - this.cameraAnchor.z);
      if (!this.cameraAnchorSettled) {
        if (dist <= 2.5 || nowMs >= this.cameraArmAtMs) {
          this.cameraAnchorSettled = true;
          this.cameraAnchor = { x: cameraTarget.x, z: cameraTarget.z };
        }
      } else if (dist > 10) {
        this.flags.cameraMoved = true;
      }
    }

    // Track current selections
    for (const sq of snapshot.squads) {
      if (sq.faction !== snapshot.playerFaction || sq.aliveCount <= 0) continue;
      if (selectedSquadIds.has(sq.id)) {
        if (sq.kind === 'RIFLE_SQUAD') this.flags.rifleSquadSelected = true;
        if (sq.kind === 'RECON_TEAM') this.flags.reconSelected = true;
      }
    }

    // Step 2 fallback: also mark Flag B reached if a player squad enters capture zone or Flag B flips
    const flagB = snapshot.flags.find((f) => f.id === 'B');
    if (flagB) {
      if (flagB.owner === snapshot.playerFaction) {
        this.flags.orderGiven = true;
        this.flags.orderGivenNearFlagB = true;
      } else if (
        snapshot.squads.some(
          (sq) =>
            sq.faction === snapshot.playerFaction &&
            sq.aliveCount > 0 &&
            Math.hypot(sq.center.x - flagB.x, sq.center.z - flagB.z) <= 28
        )
      ) {
        this.flags.orderGiven = true;
        this.flags.orderGivenNearFlagB = true;
      }
    }

    const [g1, g2] = this.getGoalsForStep(this.step);
    if (g1 && g2) {
      if (this.advanceAtMs === null) {
        this.advanceAtMs = nowMs + AUTO_ADVANCE_MS;
      } else if (nowMs >= this.advanceAtMs) {
        this.advanceStep();
      }
    } else {
      this.advanceAtMs = null;
    }
  }

  public getBeacon(snapshot: RenderSnapshot, lang: Language): TutorialBeacon | null {
    if (!this.active || this.completed) return null;
    const t = getTranslations(lang);
    const stepText = t.tutorial.steps[this.step];
    const label = stepText?.beaconLabel;

    switch (this.step) {
      case 0: {
        const sq = snapshot.squads.find(
          (s) => s.faction === snapshot.playerFaction && s.kind === 'RIFLE_SQUAD' && s.aliveCount > 0
        );
        return {
          x: sq ? sq.center.x : 148,
          z: sq ? sq.center.z : 184,
          radius: 9,
          label,
        };
      }
      case 1: {
        const b = getFlagB(snapshot);
        return { x: b.x, z: b.z, radius: 16, label };
      }
      case 2: {
        const b = getFlagB(snapshot);
        return { x: b.x, z: b.z, radius: 14, label };
      }
      case 3: {
        const wb = getNearestIntactBuildingToFlagB(snapshot);
        return { x: wb.x, z: wb.z, radius: wb.radius, label };
      }
      case 4:
        return { x: 166, z: 190, radius: 12, label };
      case 5: {
        const recon = snapshot.squads.find(
          (s) => s.faction === snapshot.playerFaction && s.kind === 'RECON_TEAM' && s.aliveCount > 0
        );
        return {
          x: recon ? recon.center.x : 136,
          z: recon ? recon.center.z : 158,
          radius: 9,
          label,
        };
      }
      default:
        return null;
    }
  }

  public getFocusTarget(snapshot: RenderSnapshot): Vec2 {
    switch (this.step) {
      case 0: {
        const sq = snapshot.squads.find(
          (s) => s.faction === snapshot.playerFaction && s.kind === 'RIFLE_SQUAD' && s.aliveCount > 0
        );
        return sq ? { x: sq.center.x, z: sq.center.z } : { x: 148, z: 184 };
      }
      case 1:
      case 2:
        return getFlagB(snapshot);
      case 3: {
        const wb = getNearestIntactBuildingToFlagB(snapshot);
        return { x: wb.x, z: wb.z };
      }
      case 4:
        return { x: 166, z: 190 };
      case 5: {
        const recon = snapshot.squads.find(
          (s) => s.faction === snapshot.playerFaction && s.kind === 'RECON_TEAM' && s.aliveCount > 0
        );
        return recon ? { x: recon.center.x, z: recon.center.z } : { x: 136, z: 158 };
      }
      default:
        return getFlagB(snapshot);
    }
  }

  public getState(): TutorialDebugState {
    return {
      active: this.active,
      step: this.step,
      stepNumber: Math.min(TOTAL_STEPS, this.step + 1),
      completed: this.completed,
      skippedSteps: [...this.skippedSteps],
      goals: this.getGoalsForStep(this.step),
      flags: { ...this.flags },
    };
  }

  public render(visible: boolean, lang: Language): void {
    const show = visible && this.active;
    this.container.hidden = !show;
    if (!show) return;

    const t = getTranslations(lang);
    const goals = this.getGoalsForStep(this.step);
    const key = `${lang}|${this.step}|${this.completed}|${goals[0]}|${goals[1]}`;
    if (key === this.lastRenderKey) return;
    this.lastRenderKey = key;

    if (this.completed) {
      this.container.innerHTML = `
        <section class="tutorial-done-card panel-glass interactive" data-testid="tutorial-complete-card">
          <div class="tutorial-badge-row">
            <span class="badge badge-rescue">${natoIcon('TARGET', 'badge-ico')}${escapeHtml(t.tutorial.badge)}</span>
            <span class="tutorial-step-count icon-label-row">6 / 6 ${natoIcon('CHECK', 'btn-ico')}</span>
          </div>
          <h3>${escapeHtml(t.tutorial.doneTitle)}</h3>
          <p>${escapeHtml(t.tutorial.doneBody)}</p>
          <div class="tutorial-done-actions">
            <button type="button" class="primary" data-tut="start-beginner" data-testid="tutorial-start-beginner-btn">
              ${escapeHtml(t.tutorial.startBeginnerMatch)}
            </button>
            <button type="button" data-tut="exit" data-testid="tutorial-exit-btn">
              ${escapeHtml(t.tutorial.exitBootcamp)}
            </button>
          </div>
        </section>
      `;
      this.container.querySelector('[data-tut="start-beginner"]')?.addEventListener('click', () => {
        this.callbacks.onStartBeginnerMatch();
      });
      this.container.querySelector('[data-tut="exit"]')?.addEventListener('click', () => {
        this.callbacks.onExit();
      });
      return;
    }

    const stepData = t.tutorial.steps[this.step];
    const progressDots = Array.from({ length: TOTAL_STEPS }, (_, idx) => {
      const cls = idx < this.step ? 'done' : idx === this.step ? 'current' : '';
      return `<span class="tut-dot ${cls}"></span>`;
    }).join('');
    const allDone = goals[0] && goals[1];

    this.container.innerHTML = `
      <aside class="tutorial-card panel-glass interactive ${allDone ? 'step-done' : ''}" data-testid="tutorial-card">
        <div class="tutorial-badge-row">
          <span class="badge badge-alert">${natoIcon('TARGET', 'badge-ico')}${escapeHtml(t.tutorial.badge)}</span>
          <span class="tutorial-step-count">${escapeHtml(t.tutorial.stepOf.replace('{n}', String(this.step + 1)))}</span>
        </div>
        <div class="tut-progress">${progressDots}</div>
        <h3 class="tutorial-title">${escapeHtml(stepData.title)}</h3>
        <p class="tutorial-hint">${escapeHtml(stepData.hint)}</p>
        <ul class="tutorial-goals">
          <li class="${goals[0] ? 'done' : ''}">
            <span class="goal-check">${natoIcon(goals[0] ? 'CHECK' : 'DOT', 'badge-ico-only')}</span>
            <span>${escapeHtml(stepData.goals[0])}</span>
          </li>
          <li class="${goals[1] ? 'done' : ''}">
            <span class="goal-check">${natoIcon(goals[1] ? 'CHECK' : 'DOT', 'badge-ico-only')}</span>
            <span>${escapeHtml(stepData.goals[1])}</span>
          </li>
        </ul>
        <div class="tutorial-actions">
          <button type="button" class="blue-active" data-tut="focus" data-testid="tutorial-focus-btn">${escapeHtml(t.tutorial.focusTarget)}</button>
          <button type="button" data-tut="skip" data-testid="tutorial-skip-btn">${escapeHtml(t.tutorial.nextOrSkip)}</button>
        </div>
        <button type="button" class="tut-exit-link" data-tut="exit" data-testid="tutorial-exit-btn">${escapeHtml(t.tutorial.exitBootcamp)}</button>
      </aside>
    `;

    this.container.querySelector('[data-tut="focus"]')?.addEventListener('click', () => {
      this.flags.cameraMoved = true;
      this.callbacks.onFocusTarget();
    });
    this.container.querySelector('[data-tut="skip"]')?.addEventListener('click', () => {
      this.callbacks.onSkipStep();
    });
    this.container.querySelector('[data-tut="exit"]')?.addEventListener('click', () => {
      this.callbacks.onExit();
    });
  }
}
