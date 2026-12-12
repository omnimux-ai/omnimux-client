import type { CapabilityCatalog } from '../api.ts';
import { directoryChannelGroups, resolveLineConstraints } from './channelGroups.ts';
import { setLineConstraintResolver } from './lineConstraints.ts';

// Shared contract surfaces (slot layout, operation lists, parameter controls) reach the
// lines through the catalog they already hold, so the lookup is installed with the same
// directory rows the picker reads. Without a catalog the resolver returns nothing and every
// surface keeps the full model declaration — the safe default.
setLineConstraintResolver((modelId, routing, catalog) => resolveLineConstraints(
  modelId,
  routing,
  directoryChannelGroups(catalog as CapabilityCatalog | null | undefined, modelId),
  null,
));
