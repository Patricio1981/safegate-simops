import { HazardClass, SimopsCompatibility, ZoneRelation } from './types';

export interface HazardPairEvaluation {
  compatibility: SimopsCompatibility;
  reason: string;
}

const SAME_ZONE_MATRIX: Record<HazardClass, Record<HazardClass, HazardPairEvaluation>> = {
  HOT_WORK: {
    HOT_WORK: {
      compatibility: 'RESTRICTED',
      reason: 'Concurrent hot work in the same zone requires coordinated fire watch and spark barriers.',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Ignition source (HOT_WORK) cannot coincide with open/purged hydrocarbon line (FLAMMABLE_LINE).',
    },
    CONFINED_SPACE: {
      compatibility: 'PROHIBITED',
      reason: 'Hot work fumes, oxygen depletion, and ignition risk prohibit simultaneous confined-space entry.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'RESTRICTED',
      reason: 'Hot work near electrical LOTO requires fire-blanket shielding and verified zero-energy boundary.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason: 'Suspended overhead loads cannot travel over active welding and pressurized gas cylinders.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason: 'High-pressure testing or radiography cannot coincide with hot work in the same zone.',
    },
  },
  FLAMMABLE_LINE: {
    HOT_WORK: {
      compatibility: 'PROHIBITED',
      reason: 'Open/purged hydrocarbon line (FLAMMABLE_LINE) cannot coincide with ignition source (HOT_WORK).',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Multiple simultaneous hydrocarbon line openings in the same zone compound vapor release risk.',
    },
    CONFINED_SPACE: {
      compatibility: 'PROHIBITED',
      reason: 'Hydrocarbon vapor ingress creates fatal explosive/toxic atmosphere in confined spaces.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'PROHIBITED',
      reason: 'Switchgear switching or arc-flash risk is prohibited during hydrocarbon line opening/purging.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason: 'Dropped load could rupture an open or pressurized flammable line.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason: 'High-energy pressure release or NDT equipment cannot operate alongside open flammable lines.',
    },
  },
  CONFINED_SPACE: {
    HOT_WORK: {
      compatibility: 'PROHIBITED',
      reason: 'Confined-space entry cannot coincide with hot work in the same zone.',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Confined-space entry is prohibited during nearby hydrocarbon line opening or purging.',
    },
    CONFINED_SPACE: {
      compatibility: 'RESTRICTED',
      reason: 'Dual confined-space entries require coordinated standby attendants and unified rescue plan.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'RESTRICTED',
      reason: 'Confined-space entry with electrical LOTO requires verified zero-energy lockbox sign-off.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason: 'Overhead lifting over a confined-space access point blocks rescue egress and creates drop hazards.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason: 'Pressure testing or radiography is prohibited while personnel are inside a confined space.',
    },
  },
  ELECTRICAL_LOTO: {
    HOT_WORK: {
      compatibility: 'RESTRICTED',
      reason: 'Electrical LOTO with concurrent hot work requires spark shielding and verified zero-energy boundary.',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Electrical LOTO switching cannot coincide with flammable line opening/purging.',
    },
    CONFINED_SPACE: {
      compatibility: 'RESTRICTED',
      reason: 'Electrical LOTO with confined-space entry requires coordinated group LOTO lockbox verification.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'RESTRICTED',
      reason: 'Concurrent electrical LOTO permits require multi-craft group lockout coordination.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason:
        'Overhead crane lifting in the same bay exposes electrical LOTO personnel and open busbars/switchgear to load swing, dropped rigging, and arc-flash hazards.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason:
        'High-pressure blast/jet hazard and ionizing radiography radiation prohibit electrical LOTO personnel in the same zone.',
    },
  },
  OVERHEAD_CRANE: {
    HOT_WORK: {
      compatibility: 'PROHIBITED',
      reason: 'Overhead crane lifting is prohibited over active hot work and gas cylinders.',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Overhead crane lifting is prohibited over open or purging flammable lines.',
    },
    CONFINED_SPACE: {
      compatibility: 'PROHIBITED',
      reason: 'Overhead crane lifting is prohibited over active confined-space entry points.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'PROHIBITED',
      reason:
        'Overhead crane lifting in the same bay exposes electrical LOTO personnel and open busbars/switchgear to load swing, dropped rigging, and arc-flash hazards.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason: 'Dual overhead crane lifts in the same bay present swing/anti-collision hazards.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason: 'Suspended overhead loads cannot pass over pressurized vessels or NDT exclusion zones.',
    },
  },
  PRESSURE_NDT: {
    HOT_WORK: {
      compatibility: 'PROHIBITED',
      reason: 'Pressure testing / NDT is prohibited alongside hot work in the same zone.',
    },
    FLAMMABLE_LINE: {
      compatibility: 'PROHIBITED',
      reason: 'Pressure testing / NDT is prohibited alongside flammable line opening/purging.',
    },
    CONFINED_SPACE: {
      compatibility: 'PROHIBITED',
      reason: 'Pressure testing / NDT is prohibited while personnel are inside a confined space.',
    },
    ELECTRICAL_LOTO: {
      compatibility: 'PROHIBITED',
      reason:
        'High-pressure blast/jet hazard and ionizing radiography radiation prohibit electrical LOTO personnel in the same zone.',
    },
    OVERHEAD_CRANE: {
      compatibility: 'PROHIBITED',
      reason: 'Pressure testing / NDT cannot coincide with overhead lifting in the same zone.',
    },
    PRESSURE_NDT: {
      compatibility: 'PROHIBITED',
      reason: 'Overlapping pressure test or radiography exclusion zones are prohibited.',
    },
  },
};

/**
 * Deterministic hazard-pair evaluator across same, adjacent, and vertical zones.
 * `relation` describes where `existing` is located relative to `candidate`:
 * - `VERTICAL_ABOVE`: existing permit is ABOVE candidate permit.
 * - `VERTICAL_BELOW`: existing permit is BELOW candidate permit.
 */
export function evaluateHazardPair(
  candidateHazard: HazardClass,
  existingHazard: HazardClass,
  relation: ZoneRelation,
): HazardPairEvaluation {
  if (relation === 'NONE') {
    return { compatibility: 'ALLOWED', reason: 'Spatially independent zones.' };
  }

  if (relation === 'SAME_ZONE') {
    return SAME_ZONE_MATRIX[candidateHazard][existingHazard];
  }

  if (relation === 'ADJACENT_ZONE') {
    // Hydrocarbon vapor/blast propagation to adjacent zones
    if (candidateHazard === 'FLAMMABLE_LINE' || existingHazard === 'FLAMMABLE_LINE') {
      const other = candidateHazard === 'FLAMMABLE_LINE' ? existingHazard : candidateHazard;
      if (other === 'HOT_WORK') {
        return {
          compatibility: 'PROHIBITED',
          reason: 'Flammable vapor dispersion propagates to adjacent zone, prohibiting HOT_WORK.',
        };
      }
      if (other === 'CONFINED_SPACE') {
        return {
          compatibility: 'PROHIBITED',
          reason: 'Flammable/toxic vapor can migrate into adjacent confined space.',
        };
      }
      if (other === 'FLAMMABLE_LINE') {
        return {
          compatibility: 'RESTRICTED',
          reason: 'Adjacent hydrocarbon line openings require unified vapor-monitoring and emergency isolation.',
        };
      }
      return {
        compatibility: 'RESTRICTED',
        reason: `Adjacent FLAMMABLE_LINE requires ignition-source control and gas monitoring for ${other}.`,
      };
    }

    // Radiography / high-pressure exclusion perimeter propagation
    if (candidateHazard === 'PRESSURE_NDT' || existingHazard === 'PRESSURE_NDT') {
      return {
        compatibility: 'RESTRICTED',
        reason: 'Adjacent PRESSURE_NDT requires verified blast/radiation shielding and exclusion perimeter.',
      };
    }

    // Welding fumes, heat transfer & spark ingress to adjacent confined space (SafeGate rule)
    if (
      (candidateHazard === 'HOT_WORK' && existingHazard === 'CONFINED_SPACE') ||
      (candidateHazard === 'CONFINED_SPACE' && existingHazard === 'HOT_WORK')
    ) {
      return {
        compatibility: 'RESTRICTED',
        reason:
          'Adjacent HOT_WORK requires sealing shared openings, isolating confined-space ventilation intakes, and continuous CO/fume monitoring.',
      };
    }

    // Crane boom/load swing across adjacent bays (SafeGate rule)
    if (candidateHazard === 'OVERHEAD_CRANE' || existingHazard === 'OVERHEAD_CRANE') {
      const other = candidateHazard === 'OVERHEAD_CRANE' ? existingHazard : candidateHazard;
      if (other === 'ELECTRICAL_LOTO') {
        return {
          compatibility: 'RESTRICTED',
          reason:
            'Adjacent OVERHEAD_CRANE near ELECTRICAL_LOTO requires dedicated signalperson and minimum electrical approach boundary clearance.',
        };
      }
      if (other === 'OVERHEAD_CRANE') {
        return {
          compatibility: 'RESTRICTED',
          reason:
            'Adjacent OVERHEAD_CRANE operations require coordinated lift plans, anti-collision slew limiters, and dedicated signalpersons across shared swing arcs (SafeGate rule).',
        };
      }
      return {
        compatibility: 'RESTRICTED',
        reason: `Adjacent OVERHEAD_CRANE near ${other} requires swing-radius barricades, load-path exclusion, and a dedicated signalperson to prevent boom/load encroachment (SafeGate rule).`,
      };
    }

    return { compatibility: 'ALLOWED', reason: 'No cross-zone hazard propagation between adjacent bays.' };
  }

  // Vertical relationships: determine upperHazard vs lowerHazard
  const upperHazard = relation === 'VERTICAL_ABOVE' ? existingHazard : candidateHazard;
  const lowerHazard = relation === 'VERTICAL_ABOVE' ? candidateHazard : existingHazard;

  // Suspended loads above ANY work below -> PROHIBITED
  if (upperHazard === 'OVERHEAD_CRANE') {
    return {
      compatibility: 'PROHIBITED',
      reason:
        'OVERHEAD_CRANE directly above prohibits all personnel operations in the drop zone below (OSHA 29 CFR 1910.179(n)(3)(vi): avoid carrying loads over people).',
    };
  }

  // Hot work sparks/slag falling from above (or rising vapor from lower flammable line)
  if (upperHazard === 'HOT_WORK') {
    if (lowerHazard === 'FLAMMABLE_LINE') {
      return {
        compatibility: 'PROHIBITED',
        reason: 'Upper HOT_WORK sparks and rising vapor from lower FLAMMABLE_LINE create an explosion hazard.',
      };
    }
    if (lowerHazard === 'CONFINED_SPACE') {
      return {
        compatibility: 'PROHIBITED',
        reason: 'Falling sparks/fumes from upper HOT_WORK prohibit CONFINED_SPACE directly below.',
      };
    }
    return {
      compatibility: 'RESTRICTED',
      reason: 'Upper HOT_WORK requires fire-blanket deck sealing to protect personnel directly below.',
    };
  }

  // Descending heavy hydrocarbon vapor / drips from upper flammable line
  if (upperHazard === 'FLAMMABLE_LINE') {
    if (lowerHazard === 'HOT_WORK' || lowerHazard === 'CONFINED_SPACE') {
      return {
        compatibility: 'PROHIBITED',
        reason: `Descending flammable vapor/drips from upper FLAMMABLE_LINE prohibit ${lowerHazard} directly below.`,
      };
    }
    return {
      compatibility: 'RESTRICTED',
      reason: 'Upper FLAMMABLE_LINE requires drip containment and lower-level gas monitoring.',
    };
  }

  // Rising buoyant hydrocarbon/purge vapors (methane, H2, N2 displacement) from lower flammable line
  if (lowerHazard === 'FLAMMABLE_LINE') {
    if (upperHazard === 'CONFINED_SPACE') {
      return {
        compatibility: 'PROHIBITED',
        reason:
          'Rising flammable/asphyxiant vapors from lower FLAMMABLE_LINE prohibit CONFINED_SPACE directly above.',
      };
    }
    return {
      compatibility: 'RESTRICTED',
      reason:
        'Lower FLAMMABLE_LINE requires upper-level continuous gas monitoring and ignition-source control.',
    };
  }

  // Rising welding fumes, CO, and heat from lower hot work into an upper confined space (SafeGate rule)
  if (upperHazard === 'CONFINED_SPACE' && lowerHazard === 'HOT_WORK') {
    return {
      compatibility: 'RESTRICTED',
      reason:
        'Rising fumes, CO, and heat from lower HOT_WORK require sealing deck openings and continuous CO/O2 monitoring in the upper CONFINED_SPACE.',
    };
  }

  // Pressure/NDT directly above or below
  if (upperHazard === 'PRESSURE_NDT' || lowerHazard === 'PRESSURE_NDT') {
    return {
      compatibility: 'RESTRICTED',
      reason: 'Vertical PRESSURE_NDT requires structural blast/radiation clearance verification.',
    };
  }

  // Crane hoisting from a lower level beneath an occupied upper deck/gallery (SafeGate rule)
  if (lowerHazard === 'OVERHEAD_CRANE') {
    return {
      compatibility: 'RESTRICTED',
      reason: `Lower OVERHEAD_CRANE hoisting beneath ${upperHazard} requires verified vertical headroom clearance, hoist limiters, and upper-deck edge barricades (SafeGate rule).`,
    };
  }

  return { compatibility: 'ALLOWED', reason: 'No vertical hazard propagation between levels.' };
}
