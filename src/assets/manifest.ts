import rifle1Url from './audio/rifle_1.mp3?url';
import rifle2Url from './audio/rifle_2.mp3?url';
import mgBurstUrl from './audio/mg_burst.mp3?url';
import autocannonUrl from './audio/autocannon.mp3?url';
import tankCannonUrl from './audio/tank_cannon.mp3?url';
import rpgLaunchUrl from './audio/rpg_launch.mp3?url';
import explosion1Url from './audio/explosion_1.mp3?url';
import explosion2Url from './audio/explosion_2.mp3?url';
import artilleryIncomingUrl from './audio/artillery_incoming.mp3?url';
import fpvLoopUrl from './audio/fpv_loop.mp3?url';
import smokePopUrl from './audio/smoke_pop.mp3?url';
import cramBurstUrl from './audio/cram_burst.mp3?url';
import battleAmbienceUrl from './audio/battle_ambience.mp3?url';

import radioMoveUrl from './audio/radio_move.mp3?url';
import radioAttackUrl from './audio/radio_attack.mp3?url';
import radioContactUrl from './audio/radio_contact.mp3?url';
import radioSuppressedUrl from './audio/radio_suppressed.mp3?url';
import radioGarrisonUrl from './audio/radio_garrison.mp3?url';
import radioTrenchUrl from './audio/radio_trench.mp3?url';
import radioMedicUrl from './audio/radio_medic.mp3?url';
import radioFpvUrl from './audio/radio_fpv.mp3?url';
import radioArtilleryUrl from './audio/radio_artillery.mp3?url';
import radioFlagUrl from './audio/radio_flag.mp3?url';

import groundGrassMudUrl from './textures/ground_grass_mud.jpg?url';
import groundFieldUrl from './textures/ground_field.jpg?url';
import groundForestUrl from './textures/ground_forest.jpg?url';
import groundGravelUrl from './textures/ground_gravel.jpg?url';
import roadAsphaltUrl from './textures/road_asphalt.jpg?url';
import wallEasternUrl from './textures/wall_eastern.jpg?url';
import wallBrickUrl from './textures/wall_brick.jpg?url';
import wallTimberUrl from './textures/wall_timber.jpg?url';
import roofTilesUrl from './textures/roof_tiles.jpg?url';
import cobblestoneUrl from './textures/cobblestone.jpg?url';

import leafOakUrl from './textures/leaf_oak.png?url';
import leafBirchUrl from './textures/leaf_birch.png?url';
import leafSpruceUrl from './textures/leaf_spruce.png?url';
import grassTuftUrl from './textures/grass_tuft.png?url';

import portraitRifleUrl from './portraits/rifle.jpg?url';
import portraitMgUrl from './portraits/mg.jpg?url';
import portraitAtUrl from './portraits/at.jpg?url';
import portraitReconUrl from './portraits/recon.jpg?url';
import portraitEngineerUrl from './portraits/engineer.jpg?url';
import portraitMedicUrl from './portraits/medic.jpg?url';
import portraitBradleyUrl from './portraits/bradley.jpg?url';
import portraitLeopardUrl from './portraits/leopard.jpg?url';

import modelLeopardUrl from './models/leopard.glb?url';
import modelBradleyUrl from './models/bradley.glb?url';
import modelT90Url from './models/t90.glb?url';
import modelBmp3Url from './models/bmp3.glb?url';
import modelLorryUrl from './models/lorry.glb?url';
import modelDiggerUrl from './models/digger.glb?url';
import propWreckedCarUrl from './models/wrecked_car.glb?url';
import propFieldGeneratorUrl from './models/field_generator.glb?url';
import propFarmTractorUrl from './models/farm_tractor.glb?url';

import soldierWestUrl from './models/soldier_west.glb?url';
import soldierEastUrl from './models/soldier_east.glb?url';

import baseHqUrl from './models/hq.glb?url';
import baseFactoryUrl from './models/factory.glb?url';
import baseBarracksUrl from './models/barracks.glb?url';
import baseResearchUrl from './models/research.glb?url';
import baseMedicTentUrl from './models/medic_tent.glb?url';
import baseFobUrl from './models/fob.glb?url';

import type { BuildingKind, Faction, RadioCueKind, UnitKind } from '../sim/types';

export const AUDIO_SFX_ASSETS = {
  rifle_1: rifle1Url,
  rifle_2: rifle2Url,
  mg_burst: mgBurstUrl,
  autocannon: autocannonUrl,
  tank_cannon: tankCannonUrl,
  rpg_launch: rpgLaunchUrl,
  explosion_1: explosion1Url,
  explosion_2: explosion2Url,
  artillery_incoming: artilleryIncomingUrl,
  fpv_loop: fpvLoopUrl,
  smoke_pop: smokePopUrl,
  cram_burst: cramBurstUrl,
  battle_ambience: battleAmbienceUrl,
} as const;

export const AUDIO_RADIO_ASSETS: Record<RadioCueKind, string> = {
  MOVE: radioMoveUrl,
  ATTACK: radioAttackUrl,
  CONTACT: radioContactUrl,
  SUPPRESSED: radioSuppressedUrl,
  GARRISON: radioGarrisonUrl,
  TRENCH: radioTrenchUrl,
  MEDIC: radioMedicUrl,
  FPV: radioFpvUrl,
  ARTILLERY: radioArtilleryUrl,
  FLAG: radioFlagUrl,
};

export const TEXTURE_ASSETS = {
  ground_grass_mud: groundGrassMudUrl,
  ground_field: groundFieldUrl,
  ground_forest: groundForestUrl,
  ground_gravel: groundGravelUrl,
  road_asphalt: roadAsphaltUrl,
  wall_eastern: wallEasternUrl,
  wall_brick: wallBrickUrl,
  wall_timber: wallTimberUrl,
  roof_tiles: roofTilesUrl,
  cobblestone: cobblestoneUrl,
} as const;

export const FOLIAGE_ASSETS = {
  leaf_oak: leafOakUrl,
  leaf_birch: leafBirchUrl,
  leaf_spruce: leafSpruceUrl,
  grass_tuft: grassTuftUrl,
} as const;

export const PORTRAIT_ASSETS: Partial<Record<UnitKind, string>> = {
  RIFLE_SQUAD: portraitRifleUrl,
  MG_TEAM: portraitMgUrl,
  AT_TEAM: portraitAtUrl,
  RECON_TEAM: portraitReconUrl,
  ENGINEER_TEAM: portraitEngineerUrl,
  MEDEVAC_TEAM: portraitMedicUrl,
  BRADLEY: portraitBradleyUrl,
  LEOPARD_2A7V: portraitLeopardUrl,
  BMP3: portraitBradleyUrl,
  T90: portraitLeopardUrl,
};

export const MODEL_ASSETS = {
  LEOPARD_2A7V: modelLeopardUrl,
  BRADLEY: modelBradleyUrl,
  T90: modelT90Url,
  BMP3: modelBmp3Url,
  SUPPLY_LORRY: modelLorryUrl,
  AMMO_TRUCK: modelLorryUrl,
  DIGGER: modelDiggerUrl,
} as const;

export const PROP_MODEL_ASSETS = {
  WRECKED_CAR: propWreckedCarUrl,
  FIELD_GENERATOR: propFieldGeneratorUrl,
  FARM_TRACTOR: propFarmTractorUrl,
} as const;

export type PropModelKind = keyof typeof PROP_MODEL_ASSETS;

export const SOLDIER_MODEL_ASSETS: Record<Faction, string> = {
  WEST: soldierWestUrl,
  EAST: soldierEastUrl,
};

export const BASE_BUILDING_MODEL_ASSETS: Record<BuildingKind, string> = {
  HQ: baseHqUrl,
  FACTORY: baseFactoryUrl,
  BARRACKS: baseBarracksUrl,
  RESEARCH: baseResearchUrl,
  MEDIC_TENT: baseMedicTentUrl,
  FOB: baseFobUrl,
};

/**
 * Decodes data URIs (inlined by vite-plugin-singlefile) purely in JS with zero
 * fetch() so Safari file:// works seamlessly, and uses fetch() on HTTP URLs.
 */
export async function loadBinaryAsset(url: string): Promise<ArrayBuffer> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma === -1) throw new Error('Invalid data URI');
    const meta = url.slice(5, comma);
    const body = url.slice(comma + 1);
    if (meta.includes(';base64')) {
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes.buffer;
    }
    const decoded = decodeURIComponent(body);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) {
      bytes[i] = decoded.charCodeAt(i);
    }
    return bytes.buffer;
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch binary asset (${res.status}): ${url}`);
  }
  return res.arrayBuffer();
}
