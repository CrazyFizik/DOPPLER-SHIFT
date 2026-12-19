import { eExistenceModel } from '../../enums';
import { ExistenceLaw } from './ExistenceLaw';
import { HazardExistence } from './HazardExistence';
import type { IExistence } from './IExistence';
import { RadarVisits } from './RadarVisits';
import { SequentialExistence } from './SequentialExistence';

/** Builds a sighting's existence under the chosen option. */
export class Existence
{
    /** A sighting born on a detection with the truth's `pd` in a cell of `pfa`, with the amplitude's `signal` term. */
    public static Create(model: eExistenceModel, pd: number, pfa: number, random: () => number, signal = 0): IExistence
    {
        switch (model)
        {
            case eExistenceModel.RadarVisits:
                return new RadarVisits(1);
            case eExistenceModel.Sequential:
                return new SequentialExistence(pd, pfa, signal);
            case eExistenceModel.Hazard:
                return new HazardExistence(pd, pfa, signal);
            case eExistenceModel.Evidence:
                return new SequentialExistence(pd, pfa, signal, ExistenceLaw.DrawThreshold(pd, pfa, random, signal));
        }
    }
}
