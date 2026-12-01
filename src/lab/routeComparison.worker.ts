import { comparePilotRoute } from './flightComparison';
import type { TrialRequest } from './routeComparison';

self.onmessage = function (event: MessageEvent<TrialRequest>): void {
  const {route, pilot} = event.data;
  self.postMessage(comparePilotRoute(route, pilot));
};
