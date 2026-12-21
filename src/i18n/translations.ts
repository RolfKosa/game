import type {
  BuildingKind,
  CommanderPersonality,
  Difficulty,
  DrillKind,
  DrillStage,
  Faction,
  FortificationKind,
  GameMode,
  Language,
  MedicRescueState,
  ResolvedPosture,
  SoldierRole,
  Stance,
  TrenchShape,
  TrenchType,
  UnitKind,
} from '../sim/types';

export interface TutorialStepText {
  title: string;
  hint: string;
  beaconLabel: string;
  goals: [string, string];
}

export interface Translations {
  appTitle: string;
  appSubtitle: string;
  menu: {
    mode: string;
    modes: Record<GameMode, string>;
    modeDesc: Record<GameMode, string>;
    difficulty: string;
    difficulties: Record<Difficulty, string>;
    difficultyDesc: Record<Difficulty, string>;
    personality: string;
    personalities: Record<CommanderPersonality, string>;
    personalityDesc: Record<CommanderPersonality, string>;
    startBootcamp: string;
    startSkirmish: string;
    startSandbox: string;
    loadSave: string;
    resumeMatch: string;
    macGuideTitle: string;
    macGuideItems: Array<{ key: string; desc: string }>;
  };
  topBar: {
    west: string;
    east: string;
    supply: string;
    manpower: string;
    army: string;
    ammo: string;
    pause: string;
    paused: string;
    resume: string;
    speed: string;
    coverLens: string;
    coverLensTip: string;
    floorView: string;
    floorViewTip: string;
    sandbox: string;
    saveLoad: string;
    analyse: string;
    mute: string;
    unmute: string;
    help: string;
    menu: string;
    fps: string;
    tick: string;
    cutOff: string;
  };
  objective: {
    objectiveTitle: string;
    captureFlag: string;
    defendFlag: string;
    holdMajority: string;
    flyThere: string;
  };
  minimap: {
    title: string;
    lockedTitle: string;
    lockedSub: string;
    clickHint: string;
  };
  tutorial: {
    badge: string;
    stepOf: string;
    focusTarget: string;
    nextOrSkip: string;
    exitBootcamp: string;
    doneTitle: string;
    doneBody: string;
    startBeginnerMatch: string;
    steps: [
      TutorialStepText,
      TutorialStepText,
      TutorialStepText,
      TutorialStepText,
      TutorialStepText,
      TutorialStepText,
    ];
  };
  deck: {
    noSelection: string;
    noSelectionHint: string;
    multiSelected: string;
    squadsWord: string;
    vehiclesWord: string;
    soldiers: string;
    alive: string;
    downed: string;
    suppression: string;
    morale: string;
    drills: string;
    stance: string;
    stanceTips: Record<Stance, string>;
    orderButtons: {
      move: string;
      moveTip: string;
      attack: string;
      attackTip: string;
      garrison: string;
      garrisonTip: string;
      exitGarrison: string;
      exitGarrisonTip: string;
      fortify: string;
      fortifyTip: string;
      smoke: string;
      smokeTip: string;
      retreat: string;
      retreatTip: string;
    };
    garrison: string;
    exitGarrison: string;
    fortify: string;
    smoke: string;
    flyFpv: string;
    flyFpvTip: string;
    autoFpv: string;
    autoFpvTip: string;
    fpvReady: string;
    noFpv: string;
    artilleryBtn: string;
    artilleryTooltip: string;
    artilleryHint: string;
    artilleryCooldown: string;
    radioFeedTitle: string;
    alertCombat: string;
    alertFlag: string;
    tracked: string;
    cargo: string;
    hp: string;
    kills: string;
    rescues: string;
    ammo: string;
    jammed: string;
    inTrench: string;
    inBuilding: string;
    floorLabel: string;
    roofLabel: string;
    selectBuildingHint: string;
    moveClickHint: string;
    attackClickHint: string;
    smokeClickHint: string;
    quickSquads: string;
    startPauseBanner: string;
    startPauseBtn: string;
    finishTrenchFloat: string;
    supplyShortWord: string;
    menShortWord: string;
    secWord: string;
    hpWord: string;
    tabs: {
      units: string;
      trenches: string;
      base: string;
    };
    produceAt: string;
    noProducer: string;
    researchLocked: string;
    trenchShape: string;
    trenchType: string;
    startDrawTrench: string;
    finishDrawTrench: string;
    cancelTool: string;
    drawHint: string;
    fortifications: string;
    placeHint: string;
    buildHint: string;
    instantHint: string;
    queue: string;
    rotateHint: string;
    floorCutawayActive: string;
    coverLensLegend: {
      blue: string;
      orange: string;
      red: string;
    };
  };
  sandbox: {
    title: string;
    faction: string;
    spawnUnit: string;
    cancelSpawn: string;
    spawnHint: string;
    giveSupply: string;
    healAll: string;
    artillery: string;
    artilleryHint: string;
    instantBuild: string;
    close: string;
  };
  fpv: {
    modeLabel: string;
    alt: string;
    spd: string;
    bat: string;
    sig: string;
    jammingWarning: string;
    lowBattery: string;
    armed: string;
    controls: string;
    exit: string;
  };
  saveLoad: {
    title: string;
    slotPrefix: string;
    emptySlot: string;
    save: string;
    load: string;
    delete: string;
    exportJson: string;
    importJson: string;
    close: string;
    savedNotice: string;
    loadedNotice: string;
    storageUnavailable: string;
    importError: string;
    exportedNotice: string;
    tickLabel: string;
  };
  aar: {
    title: string;
    tabs: {
      battle: string;
      general: string;
      men: string;
    };
    victory: string;
    defeat: string;
    ongoing: string;
    openAnalyse: string;
    newSkirmish: string;
    close: string;
    timelineTitle: string;
    ticketsAxis: string;
    aliveAxis: string;
    metric: string;
    statsLabels: {
      tickets: string;
      kills: string;
      losses: string;
      rescues: string;
      vehiclesLost: string;
      flagsHeld: string;
      supplyDelivered: string;
    };
    generalEmpty: string;
    rosterCols: {
      name: string;
      faction: string;
      role: string;
      rank: string;
      kills: string;
      rescues: string;
      status: string;
    };
    statusLabels: {
      ACTIVE: string;
      RESCUED: string;
      KIA: string;
    };
  };
  help: {
    title: string;
    close: string;
    sections: Array<{
      heading: string;
      rows: Array<{ key: string; desc: string }>;
    }>;
  };
  units: Record<UnitKind, string>;
  unitsShort: Record<UnitKind, string>;
  roles: Record<SoldierRole, string>;
  ranks: [string, string, string, string, string];
  buildings: Record<BuildingKind, string>;
  trenchShapes: Record<TrenchShape, string>;
  trenchTypes: Record<TrenchType, string>;
  fortifications: Record<FortificationKind, string>;
  drills: Record<DrillKind, string>;
  drillsShort: Record<DrillKind, string>;
  drillTips: Record<DrillKind, string>;
  drillStages: Record<DrillStage, string>;
  stances: Record<Stance, string>;
  postures: Record<ResolvedPosture, string>;
  rescueBadges: Record<MedicRescueState, string>;
  factions: Record<Faction, string>;
  orders: {
    IDLE: string;
    MOVE: string;
    ATTACK_MOVE: string;
    GARRISON: string;
    DIG: string;
    RESCUE: string;
    RETREAT: string;
    SUPPLY_ROUTE: string;
    REARM_UNIT: string;
    RETURN_BASE: string;
  };
  notices: {
    trenchDrawn: string;
    trenchNeedPoints: string;
    structurePlaced: string;
    fortPlaced: string;
    garrisonOrdered: string;
    fortifyOrdered: string;
    fpvLaunched: string;
    noFpvAvailable: string;
    artilleryFired: string;
    supplyAdded: string;
    allHealed: string;
    moveOrdered: string;
    attackMoveOrdered: string;
    retreatOrdered: string;
    clickedBarracks: string;
    clickedFactory: string;
    clickedMedic: string;
    clickedResearch: string;
    clickedHq: string;
    clickedFob: string;
  };
}

const DE: Translations = {
  appTitle: 'SCARPLINE',
  appSubtitle: '3D Taktik-RTS · Ostkamm',
  menu: {
    mode: 'Spielmodus',
    modes: {
      TUTORIAL: 'Bootcamp (Lernmodus)',
      SKIRMISH: 'Gefecht (Eroberung)',
      SANDBOX: 'Sandbox',
    },
    modeDesc: {
      TUTORIAL: 'Geführtes 6-Schritte-Training für Kamera, Befehle, Deckung, Gräben & FPV.',
      SKIRMISH: 'Erobere Flaggen A, B & C gegen den KI-General und halte die Tickets.',
      SANDBOX: 'Unbegrenzte Tests mit Einheiten-Spawner, Artillerie & Sofortbau.',
    },
    difficulty: 'Schwierigkeit',
    difficulties: {
      BEGINNER: 'Anfänger',
      EASY: 'Leicht',
      NORMAL: 'Normal',
      HARD: 'Schwer',
      BRUTAL: 'Brutal',
    },
    difficultyDesc: {
      BEGINNER: 'Startet pausiert, 75 Sek. Ruhezeit, keine feindlichen Panzer/Drohnen.',
      EASY: 'Geringerer Gegner-Nachschub und ruhiges Tempo für den Einstieg.',
      NORMAL: 'Ausgewogenes taktisches Gefecht gegen den KI-General.',
      HARD: 'Höherer Gegner-Nachschub und spürbarer Druck auf alle Flaggen.',
      BRUTAL: 'Stark überlegene KI-Wirtschaft und aggressive Durchbrüche.',
    },
    personality: 'KI-General',
    personalities: {
      ECHELON: 'ECHELON',
      SPEARHEAD: 'SPEARHEAD',
    },
    personalityDesc: {
      ECHELON: 'Ausgewogene kombinierte Waffen, systematische Abschnitte & Gräben.',
      SPEARHEAD: 'Aggressiver Panzer- & FPV-Durchbruch auf die Mittelflagge.',
    },
    startBootcamp: '🎓 Bootcamp starten (3 Min. lernen)',
    startSkirmish: 'Gefecht starten',
    startSandbox: 'Sandbox starten',
    loadSave: 'Spielstand laden',
    resumeMatch: 'Weiterspielen',
    macGuideTitle: 'macOS Trackpad & Maus',
    macGuideItems: [
      { key: 'Pinch (2 Finger)', desc: 'Stufenlos zoomen' },
      { key: '2-Finger-Wischen', desc: 'Karte schwenken' },
      { key: 'Rechtsklick / Ctrl+Klick', desc: 'Bewegen / Angriff / Besetzen' },
      { key: 'Ziehen (Linksklick)', desc: 'Auswahlrahmen ziehen' },
      { key: 'Space / Option o. V / F', desc: 'Pause / Deckungslinse / Etagenschnitt' },
    ],
  },
  topBar: {
    west: 'WEST',
    east: 'OST',
    supply: 'Nachschub',
    manpower: 'Personal',
    army: 'Trupp',
    ammo: 'Munition',
    pause: 'Pause',
    paused: 'PAUSIERT',
    resume: 'Weiter',
    speed: 'Tempo',
    coverLens: 'Deckungslinse',
    coverLensTip: 'Sichtlinien- & Deckungslinse: Option (Alt) halten, Taste V oder klicken',
    floorView: 'Etagen',
    floorViewTip: 'Dächer & obere Stockwerke aufschneiden (Taste F)',
    sandbox: 'Sandbox',
    saveLoad: 'Speichern',
    analyse: 'ANALYSE',
    mute: 'Ton aus',
    unmute: 'Ton an',
    help: 'Hilfe',
    menu: 'Menü',
    fps: 'FPS',
    tick: 'Tick',
    cutOff: 'ABGESCHNITTEN',
  },
  objective: {
    objectiveTitle: 'Nächstes Ziel',
    captureFlag: 'Flagge {id} ({name}) erobern ({held}/3 Flaggen)',
    defendFlag: 'Flagge {id} ({name}) wird angegriffen — verteidigen!',
    holdMajority: 'Flaggen-Mehrheit halten ({held}/3) — Feind verliert Punkte!',
    flyThere: 'Hinfliegen',
  },
  minimap: {
    title: 'Taktikkarte',
    lockedTitle: 'Forschung erforderlich',
    lockedSub: 'Forschungsgebäude zerstört oder abgeschnitten',
    clickHint: 'Klick: Kamera springt',
  },
  tutorial: {
    badge: 'BOOTCAMP',
    stepOf: 'Schritt {n} von 6',
    focusTarget: 'Zum Ziel fliegen',
    nextOrSkip: 'Weiter / Überspringen',
    exitBootcamp: 'Bootcamp beenden',
    doneTitle: 'Bootcamp abgeschlossen!',
    doneBody: 'Stark gemacht! Du kennst jetzt Kamera, 1-Klick-Befehle, Deckungslinse, Häuserkampf, Schützengräben und FPV-Drohnen.',
    startBeginnerMatch: 'Jetzt Gefecht starten (Anfänger)',
    steps: [
      {
        title: 'Kamera & Trupp auswählen',
        hint: 'Bewege die Karte mit WASD oder 2-Finger-Wischen und wähle deinen Jägertrupp unten in der Schnellleiste oder auf der Karte.',
        beaconLabel: 'Jägertrupp',
        goals: [
          'Kamera über 10 m bewegen (oder „Zum Ziel fliegen“)',
          'Jägertrupp auswählen',
        ],
      },
      {
        title: 'Befehl geben & Flagge B',
        hint: 'Nutze die 1-Klick-Schaltfläche „➔ Bewegen“ oder „⚔ Angreifen“ (oder Rechtsklick / 2-Finger-Klick) Richtung Flagge B (Ostkamm).',
        beaconLabel: 'Flagge B',
        goals: [
          'Bewegungs- oder Angriffsbefehl erteilen',
          'Ziel Richtung Flagge B (Ostkamm) setzen',
        ],
      },
      {
        title: 'Pause & Deckungslinse',
        hint: 'Pausiere das Gefecht mit der Leertaste (oder Button) und prüfe mit der Deckungslinse (Option / V) blaue Deckung gegen rotes Kreuzfeuer.',
        beaconLabel: 'Deckung prüfen',
        goals: [
          'Pause mit Leertaste oder Button umschalten',
          'Deckungslinse aktivieren (Option / V / Button)',
        ],
      },
      {
        title: 'Gebäude besetzen & Etagen',
        hint: 'Klicke „🏠 Haus besetzen“ und dann das markierte Dorfhaus bei Flagge B (oder Rechtsklick aufs Haus). Schalte dann den Etagenschnitt (F) ein.',
        beaconLabel: 'Dorfhaus',
        goals: [
          'Trupp in ein Gebäude schicken',
          'Etagenschnitt einschalten (Button oder Taste F)',
        ],
      },
      {
        title: 'Schützengraben ziehen',
        hint: 'Wechsle rechts auf „Gräben“, klicke „Graben ziehen“, setze 2+ Punkte am Westkamm und klicke den grünen Button „✓ Graben fertigstellen“.',
        beaconLabel: 'Westkamm',
        goals: [
          'Graben-Werkzeug starten („Gräben“ → „Graben ziehen“)',
          'Graben mit 2+ Punkten fertigstellen',
        ],
      },
      {
        title: 'FPV-Drohne starten',
        hint: 'Wähle deinen „Aufklärer + FPV“ Trupp und starte die Drohne per „FPV Auto-Start“ oder „FPV selbst fliegen“ (Esc beendet den Flug).',
        beaconLabel: 'Aufklärer + FPV',
        goals: [
          'Trupp „Aufklärer + FPV“ auswählen',
          'FPV-Drohne starten (Auto oder selbst fliegen)',
        ],
      },
    ],
  },
  deck: {
    noSelection: 'Keine Einheit gewählt',
    noSelectionHint: 'Trupp anklicken, Rahmen ziehen oder Schnellleiste nutzen',
    multiSelected: 'Auswahl',
    squadsWord: 'Trupps',
    vehiclesWord: 'Fahrzeuge',
    soldiers: 'Soldaten',
    alive: 'Einsatzbereit',
    downed: 'Verwundet',
    suppression: 'Niederhaltung',
    morale: 'Moral',
    drills: 'Taktik-Drill',
    stance: 'Haltung',
    stanceTips: {
      AUTO: 'Automatisch: Soldaten wählen Haltung je nach Deckung und Feindfeuer.',
      STAND: 'Steht: Schnellste Bewegung und bestes Schussfeld, aber volle Trefferfläche.',
      CROUCH: 'Kniet: Guter Kompromiss aus Deckung und Übersicht.',
      PRONE: 'Liegt: Beste Deckung gegen Artillerie und MG-Feuer, aber langsam.',
    },
    orderButtons: {
      move: '➔ Bewegen',
      moveTip: 'Trupp oder Fahrzeug per Linksklick an eine Zielposition schicken (ohne Rechtsklick)',
      attack: '⚔ Angreifen',
      attackTip: 'Angriffsmarsch: Rückt per Linksklick vor und bekämpft Feinde auf Sicht',
      garrison: '🏠 Haus besetzen',
      garrisonTip: 'Anschließend ein Dorfhaus anklicken, damit der Trupp Deckung auf den Etagen nimmt',
      exitGarrison: '🚪 Verlassen',
      exitGarrisonTip: 'Besetztes Gebäude sofort verlassen',
      fortify: '🧱 Befestigen',
      fortifyTip: 'Gebäude mit Sandsäcken verstärken (1,75× Strukturpunkte, 20 Nachschub)',
      smoke: '💨 Nebel',
      smokeTip: 'Nebelwand an der angeklickten Stelle werfen, um Sichtlinien zu brechen',
      retreat: '↩ Rückzug',
      retreatTip: 'Auswahl sofort taktisch Richtung eigenes HQ zurückziehen',
    },
    garrison: 'Haus besetzen',
    exitGarrison: 'Verlassen',
    fortify: 'Befestigen',
    smoke: 'Nebel',
    flyFpv: 'FPV selbst fliegen',
    flyFpvTip: 'Drohne starten und selbst in Ego-Perspektive lenken (Esc beendet den Flug)',
    autoFpv: 'FPV Auto-Start',
    autoFpvTip: 'Drohne startet selbstständig und greift das Ziel im Kamerafokus an',
    fpvReady: 'FPV bereit',
    noFpv: 'Keine FPV',
    artilleryBtn: '💥 Artillerie',
    artilleryTooltip: 'Artillerieschlag anfordern (5 Granaten, 180 Nachschub, 35s Abklingzeit)',
    artilleryHint: 'Linksklick auf Artillerieziel · Rechtsklick/Esc bricht ab',
    artilleryCooldown: '{s}s',
    radioFeedTitle: 'Funkspruch',
    alertCombat: 'Gefecht',
    alertFlag: 'Flagge {id}',
    tracked: 'KETTE AB',
    cargo: 'Ladung',
    hp: 'Zustand',
    kills: 'Abschüsse',
    rescues: 'Rettungen',
    ammo: 'Munition',
    jammed: 'LADEHEMMUNG',
    inTrench: 'Im Graben',
    inBuilding: 'Haus',
    floorLabel: 'Stockwerk',
    roofLabel: 'Dach',
    selectBuildingHint: 'Jetzt ein Dorfhaus auf der Karte anklicken',
    moveClickHint: 'Linksklick auf Zielpunkt · Rechtsklick/Esc bricht ab',
    attackClickHint: 'Linksklick auf Angriffsziel · Rechtsklick/Esc bricht ab',
    smokeClickHint: 'Linksklick für Nebelwand · Rechtsklick/Esc bricht ab',
    quickSquads: 'Trupps',
    startPauseBanner: 'Gefecht pausiert — Befehle planen & Leertaste drücken',
    startPauseBtn: 'Los geht’s (Leertaste)',
    finishTrenchFloat: '✓ Graben fertigstellen (Enter)',
    supplyShortWord: 'Nachschub',
    menShortWord: 'Mann',
    secWord: 'Sek.',
    hpWord: 'Leben',
    tabs: {
      units: 'Trupps / Fahrzeuge',
      trenches: 'Gräben / Verteidigung',
      base: 'Basis',
    },
    produceAt: 'Produktion:',
    noProducer: 'Gebäude fehlt',
    researchLocked: 'Forschung nötig',
    trenchShape: 'Form',
    trenchType: 'Typ',
    startDrawTrench: 'Graben ziehen',
    finishDrawTrench: '✓ Graben fertigstellen',
    cancelTool: 'Abbrechen',
    drawHint: 'Linksklick setzt Punkte · Fertigstellen-Button oder Enter hebt aus',
    fortifications: 'Befestigungen',
    placeHint: 'Linksklick platziert · Q/E dreht · Esc bricht ab',
    buildHint: 'Im Basisradius platzieren · Esc bricht ab',
    instantHint: 'Sofortbau aktiv',
    queue: 'Warteschlange',
    rotateHint: 'Q/E Kamera drehen',
    floorCutawayActive: 'Etagenschnitt aktiv',
    coverLensLegend: {
      blue: 'Volldeckung (sicher)',
      orange: 'Einzelnes Schussfeld',
      red: 'Kreuzfeuer (Gefahr)',
    },
  },
  sandbox: {
    title: 'Sandbox-Werkzeug',
    faction: 'Fraktion',
    spawnUnit: 'Platzieren',
    cancelSpawn: 'Stoppen',
    spawnHint: 'Auf das Gelände klicken, um die gewählte Einheit zu spawnen.',
    giveSupply: '+1000 Nachschub',
    healAll: 'Alle heilen',
    artillery: 'Artillerieschlag',
    artilleryHint: 'Zielpunkt auf der Karte anklicken',
    instantBuild: 'Sofortbau',
    close: 'Schließen',
  },
  fpv: {
    modeLabel: 'FPV-BILDÜBERTRAGUNG',
    alt: 'HÖHE',
    spd: 'TEMPO',
    bat: 'AKKU',
    sig: 'SIGNAL',
    jammingWarning: 'STÖRSENDER! NACHWAGEN-BEREICH',
    lowBattery: 'AKKU KRITISCH',
    armed: 'SCHARF',
    controls: 'WASD lenken · ↑↓ Höhe · Space Sturzflug · Esc Beenden',
    exit: 'Beenden (Esc)',
  },
  saveLoad: {
    title: 'Spielstände & Export',
    slotPrefix: 'Platz',
    emptySlot: 'Leer',
    save: 'Speichern',
    load: 'Laden',
    delete: 'Löschen',
    exportJson: 'JSON exportieren',
    importJson: 'JSON importieren',
    close: 'Schließen',
    savedNotice: 'Spielstand gespeichert.',
    loadedNotice: 'Spielstand geladen.',
    storageUnavailable: 'Lokaler Speicher im Browser blockiert — nutze JSON Export/Import.',
    importError: 'Ungültige JSON-Spielstandsdatei.',
    exportedNotice: 'JSON-Datei heruntergeladen.',
    tickLabel: 'Tick',
  },
  aar: {
    title: 'Gefechtsanalyse',
    tabs: {
      battle: 'Die Schlacht',
      general: 'KI-General',
      men: 'Die Männer',
    },
    victory: 'SIEG',
    defeat: 'NIEDERLAGE',
    ongoing: 'LAUFENDES GEFECHT',
    openAnalyse: 'ANALYSE öffnen',
    newSkirmish: 'Neues Gefecht',
    close: 'Schließen',
    timelineTitle: 'Tickets & Einsatzbereite Soldaten im Zeitverlauf',
    ticketsAxis: 'Tickets',
    aliveAxis: 'Soldaten',
    metric: 'Kennzahl',
    statsLabels: {
      tickets: 'Tickets verbleibend',
      kills: 'Ausschaltungen',
      losses: 'Verluste',
      rescues: 'Rettungen',
      vehiclesLost: 'Verlorene Fahrzeuge',
      flagsHeld: 'Gehaltene Flaggen',
      supplyDelivered: 'Gelieferter Nachschub',
    },
    generalEmpty: 'Noch keine protokollierten Entscheidungen des KI-Generals.',
    rosterCols: {
      name: 'Name',
      faction: 'Seite',
      role: 'Rolle',
      rank: 'Rang',
      kills: 'Abschüsse',
      rescues: 'Rettungen',
      status: 'Status',
    },
    statusLabels: {
      ACTIVE: 'Aktiv',
      RESCUED: 'Gerettet',
      KIA: 'Gefallen',
    },
  },
  help: {
    title: 'Steuerung · macOS & Hotkeys',
    close: 'Schließen',
    sections: [
      {
        heading: 'macOS Trackpad & Magic Mouse',
        rows: [
          { key: 'Pinch (2 Finger)', desc: 'Stufenlos rein-/rauszoomen' },
          { key: '2-Finger-Wischen', desc: 'Kamera flüssig über das Gelände schieben' },
          { key: 'Option + Mausrad', desc: 'Zoom-Alternative auf Magic Mouse / Scrollrad' },
          { key: 'Linksklick / Ziehen', desc: 'Einheit wählen / Auswahlrahmen aufziehen' },
          { key: 'Rechtsklick / Ctrl+Klick', desc: 'Bewegen, Gebäude besetzen oder Ziel angreifen' },
        ],
      },
      {
        heading: 'Tastenkürzel',
        rows: [
          { key: 'WASD / Pfeiltasten', desc: 'Kamera bewegen (im FPV: Drohne steuern)' },
          { key: 'Q / E', desc: 'Kamera drehen / Bauvorschau rotieren' },
          { key: 'Space (Leertaste)', desc: 'Taktische Pause (im FPV: Sturzflug)' },
          { key: 'Option (Alt) halten / V', desc: 'Deckungslinse (Sichtlinien) anzeigen' },
          { key: 'F', desc: 'Etagenschnitt (FloorView) umschalten' },
          { key: 'M + Klick', desc: 'Bewegungsbefehl (Trackpad-Alternative)' },
          { key: 'Esc', desc: 'FPV / Bauwerkzeug / Fenster schließen' },
        ],
      },
    ],
  },
  units: {
    RIFLE_SQUAD: 'Jägertrupp',
    MG_TEAM: 'MG-Trupp',
    AT_TEAM: 'Panzerabwehr-Trupp',
    RECON_TEAM: 'Aufklärer + FPV',
    ENGINEER_TEAM: 'Pioniere',
    MEDEVAC_TEAM: 'Sanitätstrupp',
    BRADLEY: 'Bradley IFV',
    LEOPARD_2A7V: 'Leopard 2A7V',
    BMP3: 'BMP-3 IFV',
    T90: 'T-90 MBT',
    SUPPLY_LORRY: 'Nachschub-LKW',
    AMMO_TRUCK: 'Munitions-LKW',
    DIGGER: 'Schützenbagger',
  },
  unitsShort: {
    RIFLE_SQUAD: 'Jäger',
    MG_TEAM: 'MG-Trupp',
    AT_TEAM: 'Panzerabwehr',
    RECON_TEAM: 'Aufklärer + FPV',
    ENGINEER_TEAM: 'Pioniere',
    MEDEVAC_TEAM: 'Sanitäter',
    BRADLEY: 'Bradley',
    LEOPARD_2A7V: 'Leopard 2A7V',
    BMP3: 'BMP-3',
    T90: 'T-90',
    SUPPLY_LORRY: 'Nachschub-LKW',
    AMMO_TRUCK: 'Munitions-LKW',
    DIGGER: 'Bagger',
  },
  roles: {
    RIFLE: 'Schütze',
    MEDIC: 'Sanitäter',
    MG: 'MG-Schütze',
    AT: 'Panzerabwehr',
    MARKSMAN: 'Zielfernrohr',
    FPV_OP: 'FPV-Pilot',
    ENGINEER: 'Pionier',
    STRETCHER: 'Träger',
  },
  ranks: ['Schütze', 'Gefreiter', 'Unteroffizier', 'Feldwebel', 'Leutnant'],
  buildings: {
    HQ: 'HQ',
    FOB: 'Vorposten (FOB)',
    BARRACKS: 'Kaserne',
    FACTORY: 'Fabrik',
    RESEARCH: 'Forschung',
    MEDIC_TENT: 'Lazarettzelt',
  },
  trenchShapes: {
    ZIGZAG: 'Zickzack',
    STRAIGHT: 'Gerade',
    BAYS: 'Buchten',
    RING: 'Ring',
  },
  trenchTypes: {
    FIRE: 'Kampfgraben',
    COMMS: 'Verbindung',
  },
  fortifications: {
    MG_NEST: 'MG-Nest',
    BUNKER: 'Bunker',
    BARBED_WIRE: 'Stacheldraht',
    ANTI_FPV_NET: 'Anti-FPV-Netz',
  },
  drills: {
    AUTO: 'Automatisch (KI-Auswahl)',
    DEFAULT: 'Standard',
    SQUAD_ASSAULT: 'Gruppensturm',
    SMOKE_ASSAULT: 'Nebelsturm',
    TRENCH_ASSAULT: 'Grabensturm',
    HOUSE_ASSAULT: 'Häuserkampf',
    SUPPORT_BY_FIRE: 'Feuerschutz',
    TACTICAL_RETREAT: 'Rückzug',
  },
  drillsShort: {
    AUTO: 'Auto',
    DEFAULT: 'Normal',
    SQUAD_ASSAULT: 'Sturm',
    SMOKE_ASSAULT: 'Nebel',
    TRENCH_ASSAULT: 'Graben',
    HOUSE_ASSAULT: 'Haus',
    SUPPORT_BY_FIRE: 'Schutz',
    TACTICAL_RETREAT: 'Rückzug',
  },
  drillTips: {
    AUTO: 'Automatisch: Der Trupp wählt je nach Lage, Gelände und Deckung selbst den besten Drill.',
    DEFAULT: 'Standard: Normales Vorrücken und Verteidigen ohne Spezialmanöver.',
    SQUAD_ASSAULT: 'Gruppensturm: Ein Halbtrupp gibt Feuerschutz, der andere flankiert vorwärts.',
    SMOKE_ASSAULT: 'Nebelsturm: Wirft erst Nebel zur Deckung und stürmt dann durch den Schutz.',
    TRENCH_ASSAULT: 'Grabensturm: Sichert Gräben systematisch mit Granaten auf kurze Distanz.',
    HOUSE_ASSAULT: 'Häuserkampf: Bricht gezielt in besetzte Gebäude ein und räumt Etage für Etage.',
    SUPPORT_BY_FIRE: 'Feuerschutz: Hält Position und unterdrückt den Feind mit Dauerfeuer.',
    TACTICAL_RETREAT: 'Rückzug: Setzt sich geordnet und unter Deckung nach hinten ab.',
  },
  drillStages: {
    IDLE: 'Bereit',
    HOLDING: 'Halten',
    MOVING: 'Bewegung',
    WIN_FIREFIGHT: 'Feuerüberlegenheit',
    SMOKE_OUT: 'Nebelwand',
    FLANKING: 'Flankieren',
    BOUNDING: 'Überschlag',
    GRENADES: 'Handgranaten',
    ASSAULT_THROUGH: 'Durchbruch',
    BREACHING: 'Einbruch',
    FALLING_BACK: 'Absetzen',
    ALL_ROUND_WATCH: 'Rundum-Sicherung',
  },
  stances: {
    AUTO: 'Auto',
    STAND: 'Steht',
    CROUCH: 'Kniet',
    PRONE: 'Liegt',
  },
  postures: {
    STAND: 'Steht',
    CROUCH: 'Kniet',
    PRONE: 'Liegt',
    DOWNED: 'Verwundet',
    CARRIED: 'Getragen',
    DRAGGED: 'Gezogen',
  },
  rescueBadges: {
    NONE: '',
    MOVING_TO_CASUALTY: 'Läuft hin',
    STABILIZING: 'Stabilisiert',
    STRETCHER_2MAN: 'Auf Trage',
    SOLO_DRAG: 'Zieht weg',
    ROPE_PULL: 'Seilzug',
  },
  factions: {
    WEST: 'WEST',
    EAST: 'OST',
  },
  orders: {
    IDLE: 'Bereit',
    MOVE: 'Bewegt sich',
    ATTACK_MOVE: 'Angriffsmarsch',
    GARRISON: 'Besetzt Haus',
    DIG: 'Schanzt',
    RESCUE: 'Rettung',
    RETREAT: 'Rückzug',
    SUPPLY_ROUTE: 'Konvoi',
    REARM_UNIT: 'Munitioniert',
    RETURN_BASE: 'Rückfahrt',
  },
  notices: {
    trenchDrawn: 'Graben in Bau gegeben.',
    trenchNeedPoints: 'Mindestens 2 Punkte auf der Karte setzen.',
    structurePlaced: 'Gebäude in Bau gegeben.',
    fortPlaced: 'Befestigung in Bau gegeben.',
    garrisonOrdered: 'Befehl: Gebäude besetzen.',
    fortifyOrdered: 'Gebäude wird befestigt (1,75× Leben).',
    fpvLaunched: 'FPV-Drohne gestartet.',
    noFpvAvailable: 'Keine FPV-Ladung bei der Auswahl verfügbar.',
    artilleryFired: 'Artillerieschlag unterwegs.',
    supplyAdded: '+1000 Nachschub gutgeschrieben.',
    allHealed: 'Alle Einheiten vollständig geheilt.',
    moveOrdered: 'Bewegungsbefehl bestätigt.',
    attackMoveOrdered: 'Angriffsmarsch bestätigt.',
    retreatOrdered: 'Rückzugsbefehl bestätigt.',
    clickedBarracks: 'Kaserne: Wähle rechts „Trupps“, um Infanterie auszubilden.',
    clickedFactory: 'Fabrik: Wähle rechts „Trupps“, um Fahrzeuge & Panzer zu bauen.',
    clickedMedic: 'Lazarettzelt: Heilt Verwundete & bildet Sanitätstrupps aus.',
    clickedResearch: 'Forschung: Schaltet Minimap & schwere Panzer (Leopard/T-90) frei.',
    clickedHq: 'Hauptquartier: Nachschub-Knotenpunkt & Reserve-Ausbildung.',
    clickedFob: 'Vorposten (FOB): Erweitert Basisradius, Nachschub & Nahabwehr.',
  },
};

const EN: Translations = {
  appTitle: 'SCARPLINE',
  appSubtitle: '3D Tactical RTS · Eastern Ridge',
  menu: {
    mode: 'Game Mode',
    modes: {
      TUTORIAL: 'Bootcamp (Tutorial)',
      SKIRMISH: 'Skirmish Conquest',
      SANDBOX: 'Sandbox',
    },
    modeDesc: {
      TUTORIAL: 'Guided 6-step training covering camera, orders, cover, trenches & FPV.',
      SKIRMISH: 'Capture flags A, B & C against the AI General and drain enemy tickets.',
      SANDBOX: 'Open testbed with unit spawner, artillery strikes & instant build.',
    },
    difficulty: 'Difficulty',
    difficulties: {
      BEGINNER: 'Beginner',
      EASY: 'Easy',
      NORMAL: 'Normal',
      HARD: 'Hard',
      BRUTAL: 'Brutal',
    },
    difficultyDesc: {
      BEGINNER: 'Starts paused, 75s grace period, no enemy tanks or drones.',
      EASY: 'Lower enemy supply and a relaxed pace for getting started.',
      NORMAL: 'Balanced tactical skirmish against the AI General.',
      HARD: 'Increased enemy supply and relentless pressure on all flags.',
      BRUTAL: 'Strong AI economy bonus and aggressive breakthroughs.',
    },
    personality: 'AI General',
    personalities: {
      ECHELON: 'ECHELON',
      SPEARHEAD: 'SPEARHEAD',
    },
    personalityDesc: {
      ECHELON: 'Balanced combined arms, methodical lanes & trench lines.',
      SPEARHEAD: 'Aggressive armor & FPV push toward the center crossroads.',
    },
    startBootcamp: '🎓 Start Bootcamp (3 min tutorial)',
    startSkirmish: 'Start Skirmish',
    startSandbox: 'Start Sandbox',
    loadSave: 'Load Save',
    resumeMatch: 'Resume',
    macGuideTitle: 'macOS Trackpad & Mouse',
    macGuideItems: [
      { key: 'Pinch (2 Fingers)', desc: 'Smooth zoom' },
      { key: '2-Finger Swipe', desc: 'Pan map smoothly' },
      { key: 'Right-Click / Ctrl+Click', desc: 'Move / Attack / Garrison' },
      { key: 'Drag (Left-Click)', desc: 'Box-select squads' },
      { key: 'Space / Option or V / F', desc: 'Pause / Cover Lens / FloorView' },
    ],
  },
  topBar: {
    west: 'WEST',
    east: 'EAST',
    supply: 'Supply',
    manpower: 'People',
    army: 'Army',
    ammo: 'Ammo',
    pause: 'Pause',
    paused: 'PAUSED',
    resume: 'Resume',
    speed: 'Speed',
    coverLens: 'Cover Lens',
    coverLensTip: 'LOS & dead-ground overlay: hold Option (Alt), press V, or click',
    floorView: 'FloorView',
    floorViewTip: 'Cut away roofs & upper floors (key F)',
    sandbox: 'Sandbox',
    saveLoad: 'Save/Load',
    analyse: 'ANALYSE',
    mute: 'Mute',
    unmute: 'Unmute',
    help: 'Help',
    menu: 'Menu',
    fps: 'FPS',
    tick: 'Tick',
    cutOff: 'CUT OFF',
  },
  objective: {
    objectiveTitle: 'Next Objective',
    captureFlag: 'Capture Flag {id} ({name}) ({held}/3 flags)',
    defendFlag: 'Flag {id} ({name}) under attack — defend!',
    holdMajority: 'Hold flag majority ({held}/3) — enemy losing tickets!',
    flyThere: 'Jump',
  },
  minimap: {
    title: 'Tactical Map',
    lockedTitle: 'Research Required',
    lockedSub: 'Research building destroyed or cut off',
    clickHint: 'Click: jump camera',
  },
  tutorial: {
    badge: 'BOOTCAMP',
    stepOf: 'Step {n} of 6',
    focusTarget: 'Focus Target',
    nextOrSkip: 'Next / Skip',
    exitBootcamp: 'Exit Bootcamp',
    doneTitle: 'Bootcamp Complete!',
    doneBody: 'Well done! You now master camera control, 1-click orders, the Cover Lens, building combat, trenches, and FPV drones.',
    startBeginnerMatch: 'Start Skirmish Now (Beginner)',
    steps: [
      {
        title: 'Camera & Select Squad',
        hint: 'Pan the map with WASD or 2-finger swipe and select your Rifle Squad from the Quick Squad Strip or on the map.',
        beaconLabel: 'Rifle Squad',
        goals: [
          'Pan camera over 10m (or click Focus Target)',
          'Select your Rifle Squad',
        ],
      },
      {
        title: 'Order Squad to Flag B',
        hint: 'Use the 1-click "➔ Move" or "⚔ Attack" button (or Right-Click / 2-finger click) toward Flag B (Eastern Ridge).',
        beaconLabel: 'Flag B',
        goals: [
          'Issue a Move or Attack order',
          'Send squad toward Flag B (Ostkamm)',
        ],
      },
      {
        title: 'Pause & Cover Lens',
        hint: 'Pause the battle with Space (or button) and toggle the Cover Lens (Option / V) to see blue cover vs red crossfire.',
        beaconLabel: 'Inspect cover',
        goals: [
          'Toggle Pause with Space or button',
          'Activate Cover Lens (Option / V / button)',
        ],
      },
      {
        title: 'Garrison & FloorView',
        hint: 'Click "🏠 Garrison" and then the marked village house near Flag B (or Right-Click it). Then toggle FloorView (F).',
        beaconLabel: 'Village house',
        goals: [
          'Order a squad into a building',
          'Toggle FloorView cutaway (button or F)',
        ],
      },
      {
        title: 'Dig a Trench Line',
        hint: 'Switch palette to "Trenches", click "Draw Trench", place 2+ points on the west ridge, and click green "✓ Finish Trench".',
        beaconLabel: 'West ridge',
        goals: [
          'Start trench tool ("Trenches" → "Draw Trench")',
          'Finish a trench with 2+ points',
        ],
      },
      {
        title: 'Launch FPV Drone',
        hint: 'Select your "Recon + FPV" team and launch via "Auto FPV" or "Fly FPV Yourself" (Esc exits flight).',
        beaconLabel: 'Recon + FPV',
        goals: [
          'Select your "Recon + FPV" squad',
          'Launch an FPV drone (Auto or Manual)',
        ],
      },
    ],
  },
  deck: {
    noSelection: 'No Unit Selected',
    noSelectionHint: 'Click a squad, drag a box, or use the Quick Squad Strip',
    multiSelected: 'Selection',
    squadsWord: 'squads',
    vehiclesWord: 'vehicles',
    soldiers: 'Soldiers',
    alive: 'Ready',
    downed: 'Downed',
    suppression: 'Suppression',
    morale: 'Morale',
    drills: 'Tactical Drill',
    stance: 'Stance',
    stanceTips: {
      AUTO: 'Automatic: Soldiers choose posture based on cover and incoming fire.',
      STAND: 'Standing: Fastest movement and best firing arc, largest target profile.',
      CROUCH: 'Crouching: Balanced protection and field of view.',
      PRONE: 'Prone: Best protection against shells and MG fire, slowest movement.',
    },
    orderButtons: {
      move: '➔ Move',
      moveTip: 'Left-click any ground position to move there (no right-click required)',
      attack: '⚔ Attack',
      attackTip: 'Attack-move: left-click a target area to advance and engage enemies',
      garrison: '🏠 Garrison',
      garrisonTip: 'Click a village building next to take cover across its floors',
      exitGarrison: '🚪 Exit',
      exitGarrisonTip: 'Leave the garrisoned building immediately',
      fortify: '🧱 Fortify',
      fortifyTip: 'Reinforce a building with sandbags (1.75× health, 20 supply)',
      smoke: '💨 Smoke',
      smokeTip: 'Pop a smoke screen at the clicked spot to block enemy sightlines',
      retreat: '↩ Retreat',
      retreatTip: 'Pull selected units back toward your friendly HQ immediately',
    },
    garrison: 'Garrison',
    exitGarrison: 'Exit',
    fortify: 'Fortify',
    smoke: 'Smoke',
    flyFpv: 'Fly FPV Yourself',
    flyFpvTip: 'Launch drone in first-person flight mode (Esc exits flight)',
    autoFpv: 'Auto FPV',
    autoFpvTip: 'Launch drone automatically toward the camera target area',
    fpvReady: 'FPV Ready',
    noFpv: 'No FPV',
    artilleryBtn: '💥 Artillery',
    artilleryTooltip: 'Call Artillery Strike (5 shells, 180 supply, 35s cooldown)',
    artilleryHint: 'Left-click target area for artillery · Right-click/Esc cancels',
    artilleryCooldown: '{s}s',
    radioFeedTitle: 'Radio Feed',
    alertCombat: 'Combat',
    alertFlag: 'Flag {id}',
    tracked: 'TRACKED',
    cargo: 'Cargo',
    hp: 'Health',
    kills: 'Kills',
    rescues: 'Rescues',
    ammo: 'Ammo',
    jammed: 'JAMMED',
    inTrench: 'In trench',
    inBuilding: 'Building',
    floorLabel: 'Floor',
    roofLabel: 'Roof',
    selectBuildingHint: 'Click a village building on the map',
    moveClickHint: 'Left-click destination · Right-click/Esc cancels',
    attackClickHint: 'Left-click attack target · Right-click/Esc cancels',
    smokeClickHint: 'Left-click smoke target · Right-click/Esc cancels',
    quickSquads: 'Squads',
    startPauseBanner: 'Match paused — plan orders & press Space to start',
    startPauseBtn: 'Start Action (Space)',
    finishTrenchFloat: '✓ Finish Trench (Enter)',
    supplyShortWord: 'Supply',
    menShortWord: 'men',
    secWord: 's',
    hpWord: 'HP',
    tabs: {
      units: 'Units / Vehicles',
      trenches: 'Trenches / Defense',
      base: 'Base',
    },
    produceAt: 'Producer:',
    noProducer: 'Missing building',
    researchLocked: 'Research req.',
    trenchShape: 'Shape',
    trenchType: 'Type',
    startDrawTrench: 'Draw Trench',
    finishDrawTrench: '✓ Finish Trench',
    cancelTool: 'Cancel',
    drawHint: 'Left-click adds points · Finish button or Enter digs',
    fortifications: 'Fortifications',
    placeHint: 'Left-click places · Q/E rotates · Esc cancels',
    buildHint: 'Place inside base radius · Esc cancels',
    instantHint: 'Instant build ON',
    queue: 'Queue',
    rotateHint: 'Q/E rotate view',
    floorCutawayActive: 'FloorView active',
    coverLensLegend: {
      blue: 'Full Cover (Safe)',
      orange: 'Single Line of Sight',
      red: 'Crossfire (Danger)',
    },
  },
  sandbox: {
    title: 'Sandbox Tools',
    faction: 'Faction',
    spawnUnit: 'Spawn',
    cancelSpawn: 'Stop',
    spawnHint: 'Click terrain to spawn the selected unit.',
    giveSupply: '+1000 Supply',
    healAll: 'Heal All',
    artillery: 'Artillery Strike',
    artilleryHint: 'Click target point on the map',
    instantBuild: 'Instant Build',
    close: 'Close',
  },
  fpv: {
    modeLabel: 'FPV VIDEO LINK',
    alt: 'ALT',
    spd: 'SPD',
    bat: 'BAT',
    sig: 'SIG',
    jammingWarning: 'JAMMING! ENEMY LORRY RADIUS',
    lowBattery: 'LOW BATTERY',
    armed: 'ARMED',
    controls: 'WASD steer · ↑↓ Alt · Space Dive · Esc Exit',
    exit: 'Exit (Esc)',
  },
  saveLoad: {
    title: 'Save / Load & Export',
    slotPrefix: 'Slot',
    emptySlot: 'Empty',
    save: 'Save',
    load: 'Load',
    delete: 'Delete',
    exportJson: 'Export JSON',
    importJson: 'Import JSON',
    close: 'Close',
    savedNotice: 'Game saved.',
    loadedNotice: 'Game loaded.',
    storageUnavailable: 'Local storage blocked by browser — use JSON Export/Import.',
    importError: 'Invalid JSON save file.',
    exportedNotice: 'JSON file downloaded.',
    tickLabel: 'Tick',
  },
  aar: {
    title: 'After-Action Report',
    tabs: {
      battle: 'The Battle',
      general: 'Their General',
      men: 'The Men',
    },
    victory: 'VICTORY',
    defeat: 'DEFEAT',
    ongoing: 'BATTLE IN PROGRESS',
    openAnalyse: 'Open ANALYSE',
    newSkirmish: 'New Skirmish',
    close: 'Close',
    timelineTitle: 'Tickets & Active Soldiers Over Time',
    ticketsAxis: 'Tickets',
    aliveAxis: 'Soldiers',
    metric: 'Metric',
    statsLabels: {
      tickets: 'Tickets Remaining',
      kills: 'Kills',
      losses: 'Losses',
      rescues: 'Rescues',
      vehiclesLost: 'Vehicles Lost',
      flagsHeld: 'Flags Held',
      supplyDelivered: 'Supply Delivered',
    },
    generalEmpty: 'No AI Commander decisions logged yet.',
    rosterCols: {
      name: 'Name',
      faction: 'Side',
      role: 'Role',
      rank: 'Rank',
      kills: 'Kills',
      rescues: 'Rescues',
      status: 'Status',
    },
    statusLabels: {
      ACTIVE: 'Active',
      RESCUED: 'Rescued',
      KIA: 'KIA',
    },
  },
  help: {
    title: 'Controls · macOS & Hotkeys',
    close: 'Close',
    sections: [
      {
        heading: 'macOS Trackpad & Magic Mouse',
        rows: [
          { key: 'Pinch (2 Fingers)', desc: 'Smooth zoom in / out' },
          { key: '2-Finger Swipe', desc: 'Pan smoothly across the battlefield' },
          { key: 'Option + Wheel', desc: 'Zoom fallback on Magic Mouse / scroll wheel' },
          { key: 'Left-Click / Drag', desc: 'Select squad / drag marquee box' },
          { key: 'Right-Click / Ctrl+Click', desc: 'Move, garrison building, or attack target' },
        ],
      },
      {
        heading: 'Hotkeys',
        rows: [
          { key: 'WASD / Arrows', desc: 'Pan camera (in FPV: steer drone)' },
          { key: 'Q / E', desc: 'Rotate camera / rotate placement ghost' },
          { key: 'Space', desc: 'Tactical Pause (in FPV: dive strike)' },
          { key: 'Option (Alt) hold / V', desc: 'Cover Lens LOS overlay' },
          { key: 'F', desc: 'Toggle FloorView building cutaway' },
          { key: 'M + Click', desc: 'Move order (trackpad fallback)' },
          { key: 'Esc', desc: 'Exit FPV / cancel tool / close modal' },
        ],
      },
    ],
  },
  units: {
    RIFLE_SQUAD: 'Rifle Squad',
    MG_TEAM: 'MG Team',
    AT_TEAM: 'Anti-Tank Team',
    RECON_TEAM: 'Recon + FPV',
    ENGINEER_TEAM: 'Engineer Team',
    MEDEVAC_TEAM: 'Medevac Team',
    BRADLEY: 'Bradley IFV',
    LEOPARD_2A7V: 'Leopard 2A7V',
    BMP3: 'BMP-3 IFV',
    T90: 'T-90 MBT',
    SUPPLY_LORRY: 'Supply Lorry',
    AMMO_TRUCK: 'Ammo Truck',
    DIGGER: 'Trench Digger',
  },
  unitsShort: {
    RIFLE_SQUAD: 'Rifle Squad',
    MG_TEAM: 'MG Team',
    AT_TEAM: 'Anti-Tank',
    RECON_TEAM: 'Recon + FPV',
    ENGINEER_TEAM: 'Engineers',
    MEDEVAC_TEAM: 'Medics',
    BRADLEY: 'Bradley',
    LEOPARD_2A7V: 'Leopard 2A7V',
    BMP3: 'BMP-3',
    T90: 'T-90',
    SUPPLY_LORRY: 'Supply Truck',
    AMMO_TRUCK: 'Ammo Truck',
    DIGGER: 'Digger',
  },
  roles: {
    RIFLE: 'Rifleman',
    MEDIC: 'Medic',
    MG: 'Machine Gun',
    AT: 'Anti-Tank',
    MARKSMAN: 'Marksman',
    FPV_OP: 'FPV Pilot',
    ENGINEER: 'Engineer',
    STRETCHER: 'Bearer',
  },
  ranks: ['Private', 'Corporal', 'Sergeant', 'Staff Sgt', 'Lieutenant'],
  buildings: {
    HQ: 'HQ',
    FOB: 'FOB Outpost',
    BARRACKS: 'Barracks',
    FACTORY: 'Factory',
    RESEARCH: 'Research',
    MEDIC_TENT: 'Medic Tent',
  },
  trenchShapes: {
    ZIGZAG: 'Zigzag',
    STRAIGHT: 'Straight',
    BAYS: 'Bays',
    RING: 'Ring',
  },
  trenchTypes: {
    FIRE: 'Fire Trench',
    COMMS: 'Comms',
  },
  fortifications: {
    MG_NEST: 'MG Nest',
    BUNKER: 'Bunker',
    BARBED_WIRE: 'Barbed Wire',
    ANTI_FPV_NET: 'Anti-FPV Net',
  },
  drills: {
    AUTO: 'Auto (Smart AI)',
    DEFAULT: 'Standard',
    SQUAD_ASSAULT: 'Squad Assault',
    SMOKE_ASSAULT: 'Smoke Assault',
    TRENCH_ASSAULT: 'Trench Assault',
    HOUSE_ASSAULT: 'House Assault',
    SUPPORT_BY_FIRE: 'Support by Fire',
    TACTICAL_RETREAT: 'Tactical Retreat',
  },
  drillsShort: {
    AUTO: 'Auto',
    DEFAULT: 'Standard',
    SQUAD_ASSAULT: 'Assault',
    SMOKE_ASSAULT: 'Smoke',
    TRENCH_ASSAULT: 'Trench',
    HOUSE_ASSAULT: 'House',
    SUPPORT_BY_FIRE: 'Support',
    TACTICAL_RETREAT: 'Retreat',
  },
  drillTips: {
    AUTO: 'Automatic: Squad picks the best drill for the current situation and cover.',
    DEFAULT: 'Standard: Normal advance and hold without specialized maneuvers.',
    SQUAD_ASSAULT: 'Squad Assault: One fireteam suppresses while the other flanks forward.',
    SMOKE_ASSAULT: 'Smoke Assault: Deploys smoke cover before pushing across open ground.',
    TRENCH_ASSAULT: 'Trench Assault: Clears trenches systematically using close-range grenades.',
    HOUSE_ASSAULT: 'House Assault: Breaches occupied buildings and clears floor by floor.',
    SUPPORT_BY_FIRE: 'Support by Fire: Holds position and pins enemies with sustained fire.',
    TACTICAL_RETREAT: 'Tactical Retreat: Falls back cleanly using cover to regroup.',
  },
  drillStages: {
    IDLE: 'Ready',
    HOLDING: 'Holding',
    MOVING: 'Moving',
    WIN_FIREFIGHT: 'Win Firefight',
    SMOKE_OUT: 'Smoke Out',
    FLANKING: 'Flanking',
    BOUNDING: 'Bounding',
    GRENADES: 'Grenades',
    ASSAULT_THROUGH: 'Assault Through',
    BREACHING: 'Breaching',
    FALLING_BACK: 'Falling Back',
    ALL_ROUND_WATCH: 'All-Round Watch',
  },
  stances: {
    AUTO: 'Auto',
    STAND: 'Standing',
    CROUCH: 'Crouching',
    PRONE: 'Prone',
  },
  postures: {
    STAND: 'Standing',
    CROUCH: 'Crouching',
    PRONE: 'Prone',
    DOWNED: 'Downed',
    CARRIED: 'Carried',
    DRAGGED: 'Dragged',
  },
  rescueBadges: {
    NONE: '',
    MOVING_TO_CASUALTY: 'En route',
    STABILIZING: 'Stabilizing',
    STRETCHER_2MAN: 'On stretcher',
    SOLO_DRAG: 'Dragging',
    ROPE_PULL: 'Rope pull',
  },
  factions: {
    WEST: 'WEST',
    EAST: 'EAST',
  },
  orders: {
    IDLE: 'Ready',
    MOVE: 'Moving',
    ATTACK_MOVE: 'Attack-Move',
    GARRISON: 'Garrisoned',
    DIG: 'Digging',
    RESCUE: 'Rescue',
    RETREAT: 'Retreating',
    SUPPLY_ROUTE: 'Convoy',
    REARM_UNIT: 'Rearming',
    RETURN_BASE: 'Returning',
  },
  notices: {
    trenchDrawn: 'Trench queued for construction.',
    trenchNeedPoints: 'Place at least 2 points on the map.',
    structurePlaced: 'Structure queued for construction.',
    fortPlaced: 'Fortification queued for construction.',
    garrisonOrdered: 'Order: garrison building.',
    fortifyOrdered: 'Building fortified (1.75× health).',
    fpvLaunched: 'FPV drone launched.',
    noFpvAvailable: 'No FPV charges left in selection.',
    artilleryFired: 'Artillery strike incoming.',
    supplyAdded: '+1000 Supply granted.',
    allHealed: 'All units restored to full health.',
    moveOrdered: 'Move order confirmed.',
    attackMoveOrdered: 'Attack-move confirmed.',
    retreatOrdered: 'Retreat order confirmed.',
    clickedBarracks: 'Barracks: Select "Units" on the right to train infantry.',
    clickedFactory: 'Factory: Select "Units" on the right to build armor & trucks.',
    clickedMedic: 'Medic Tent: Heals casualties & trains Medevac teams.',
    clickedResearch: 'Research: Unlocks live minimap & heavy tanks (Leopard/T-90).',
    clickedHq: 'HQ: Supply hub & backup infantry training.',
    clickedFob: 'FOB Outpost: Extends build radius, supply & local defense.',
  },
};

export const DICTIONARY: Record<Language, Translations> = {
  de: DE,
  en: EN,
};

export function getTranslations(lang: Language): Translations {
  return DICTIONARY[lang];
}
