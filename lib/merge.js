// Combines two copies of one journal. Both snapshots are { entries, deletions } maps
// keyed by entry id; nothing here reads or writes files.
import { VaultError } from './errors.js';
import { contentOf, mergedHistory, newRevision, versionOf } from './revisions.js';
import { validateEntry } from './vault.js';

const descendsFrom = (entry, version) => (entry.history ?? []).includes(version);
const covers = (marker, entry) => marker.rev === versionOf(entry) || descendsFrom(marker, versionOf(entry));

export function planMerge(local, incoming) {
  const plan = {
    add: [], update: [], remove: [], kept: [], conflicts: [],
    // Bookkeeping that needs no decision and is not worth showing.
    silent: [], restore: [], markers: [], clearMarkers: [],
  };
  const ids = new Set([
    ...local.entries.keys(), ...incoming.entries.keys(), ...incoming.deletions.keys(),
  ]);
  for (const id of ids) {
    const here = local.entries.get(id);
    const there = incoming.entries.get(id);
    if (here && there) {
      const hereVersion = versionOf(here);
      const thereVersion = versionOf(there);
      if (contentOf(here) === contentOf(there)) {
        if (hereVersion === thereVersion || descendsFrom(here, thereVersion)) continue;
        plan.silent.push({
          ...here,
          rev: thereVersion,
          history: mergedHistory(thereVersion, hereVersion, there.history ?? [], here.history ?? []),
        });
      } else if (descendsFrom(there, hereVersion)) {
        plan.update.push(there);
      } else if (!descendsFrom(here, thereVersion)) {
        plan.conflicts.push({ id, local: here, incoming: there });
      }
    } else if (there) {
      const deletedHere = local.deletions.get(id);
      if (!deletedHere) {
        plan.add.push(there);
      } else if (!covers(deletedHere, there)) {
        plan.kept.push(there);
        plan.restore.push(there);
        plan.clearMarkers.push(id);
      }
    } else {
      const deletedThere = incoming.deletions.get(id);
      if (!deletedThere) continue;
      if (!here) {
        if (!local.deletions.has(id)) plan.markers.push(deletedThere);
      } else if (covers(deletedThere, here)) {
        plan.remove.push(here);
        plan.markers.push(deletedThere);
      } else {
        plan.kept.push(here);
      }
    }
  }
  return plan;
}

function resolve({ local, incoming }, choice) {
  let content;
  if (choice === 'local') content = local;
  else if (choice === 'incoming') content = incoming;
  else if (choice?.combined) content = validateEntry(choice.combined);
  else throw new VaultError('Choose what to keep for every clash.');
  const rev = newRevision();
  const { date, time, text, emotions, location } = content;
  return {
    id: local.id,
    date,
    time: time ?? '',
    text,
    emotions,
    location,
    position: local.position,
    createdAt: [local.createdAt, incoming.createdAt].sort()[0],
    updatedAt: new Date().toISOString(),
    rev,
    // Both old versions become ancestors, so the same clash is not asked twice.
    history: mergedHistory(
      rev, versionOf(local), versionOf(incoming), local.history ?? [], incoming.history ?? [],
    ),
  };
}

// Turns a plan and the answers to its clashes into changes for Vault.applyMerge.
export function applyChoices(plan, choices = {}) {
  const resolved = plan.conflicts.map((conflict) => resolve(conflict, choices[conflict.id]));
  return {
    upserts: [...plan.add, ...plan.update, ...plan.silent, ...plan.restore, ...resolved],
    removals: plan.remove.map((entry) => entry.id),
    markers: plan.markers,
    clearMarkers: plan.clearMarkers,
  };
}
