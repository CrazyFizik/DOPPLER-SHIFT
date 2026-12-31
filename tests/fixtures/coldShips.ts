// Import this first in a test whose premise is a ship that hides while it coasts. It dims every ship's
// radiators until a quiet hull shows in infrared only inside a search radar's reach, whatever brightness
// the game runs at. Modules that derive tables from the tuning load after it.
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';

(SensorTuning.ir as { radiatorBrightness: number }).radiatorBrightness = 0.01;
