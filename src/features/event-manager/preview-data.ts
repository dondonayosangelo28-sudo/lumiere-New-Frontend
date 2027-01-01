import * as opsStore from '../../operations/store';
import { recordWorkflowAuditCoordinated } from '../../auth/crossRoleAudit';
import { verifiedStorageSetItem } from '../../operations/storage-errors';
import { normalizeEmailAddress, requireAccountId, resolveAccountByEmailUnambiguously } from '../../auth/identity';
import { currentAccountLookup } from '../../operations/identity-helpers';
import { removeDeletedPitchNotes } from './mood-board/board-comments';
import { hasEventEnded } from './shared';
import { isVenueLocation, SEED_EVENT_VENUE_LOCATIONS, type VenueLocation } from '../../operations/venue-location';
import { validateBudget } from './pitch-editor/budget';
import {
  computeEventSchedulingBuffer,
  isEventStartBlockedInManila,
} from '../../operations/scheduling';
import { datePart } from './shared';
import { assets, themes, type ApprovalCheckRecord, type Availability, type Brief, type Project } from './model';
import { unconfirmedStockWarnings, withStockState } from './stock-policy';

export type StudioUser = { accountId?: number | string | null; name: string; email: string };

type Audit = { actor: string; action: string; at: string; revision: number };
type Record = { project: Project; audit: Audit[] };
type Action =
  | { action: 'availability'; brief: Brief; id?: string }
  | { action: 'save'; brief: Brief; id?: string; revision: number; status?: Project['status']; eventId?: string }
  | { action: 'approve'; id: string; revision: number; approvalNote: string; approvalChecks?: ApprovalCheckRecord[] }
  | { action: 'delete'; id: string; revision: number };

const legacyNamespace = 'lumiere-event-manager-preview-v1';
const namespace = 'lumiere-event-manager-preview-v2';
const day = 86_400_000;
const storageKey = (user: StudioUser) => `${namespace}:${requireAccountId(user.accountId)}`;

function buildSeedRecords(user: StudioUser): Record[] {
  const actor = user.name || 'Event Manager';

  const angeloProject: Project = {
    id: 'evt-angelo-22',
    status: 'approved',
    revision: 2,
    processedBy: actor,
    createdAt: '2026-12-01T02:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
    approvedAt: '2026-12-03T08:00:00.000Z',
    approvalNote: 'Approved for Midnight Blue 22nd birthday celebration; stock vases, LED candles, AV wall/sound rental, and backlit 22 backdrop confirmed.',
    brief: {
      title: '22nd Birthday Angelo Dondonayos',
      client: 'Angelo Dondonayos',
      clientEmail: 'angelo.dondonayos@example.ph',
      start: '2026-12-18T18:00',
      end: '2026-12-18T23:30',
      pax: 100,
      venue: 'Metro Manila function hall',
      venueLocation: SEED_EVENT_VENUE_LOCATIONS['evt-angelo-22'],
      theme: 'Midnight Blue',
      estimatedBudget: 320000,
      notes: 'Midnight Blue lounge layout for 100 guests. 12 glass vases and 24 LED candles on cocktail and VIP tables; backlit 22 backdrop centered behind main stage.',
      pins: [
        { id: 'pin-angelo-1', title: 'Midnight Blue', image: '/event-manager-images/newyear.jpg', x: 5, y: 5, width: 300, rotation: -1 },
        { id: 'pin-angelo-2', title: 'Clear glass vase', image: '/event-manager-images/cutouts/evtast-0016.webp', x: 46, y: 12, width: 180, rotation: 1 },
      ],
      requirements: [
        { assetId: 'evtast-0016', quantity: 12, manualQuantity: 12, boardQuantity: 1 },
        { assetId: 'evtast-0019', quantity: 24, manualQuantity: 24, boardQuantity: 0 },
      ],
      customItems: [
        {
          id: 'cust-angelo-backdrop',
          name: 'Backlit 22 backdrop',
          quantity: 1,
          dimensions: '2.4m H × 3.2m W × 0.45m D',
          materials: 'CNC-routed matte midnight-blue acrylic face, powder-coated steel truss frame, 24V warm-cool LED strip array',
          colors: 'Midnight Blue (#102542) & Cool Silver Glow (#E2E8F0)',
          finish: 'Satin anti-glare architectural paint with diffused acrylic edge halo',
          instructions: 'Recess 24V power supply in weighted rear plinth; test dimmer controller and stage-anchor ballast prior to dispatch.',
          referenceImages: ['/event-manager-images/newyear.jpg'],
        },
      ],
      rentals: [
        {
          id: 'rnt-angelo-1',
          entryType: 'supplier',
          vendorId: 'sample-av',
          name: 'Hiraya Audiovisual',
          vendorName: 'Hiraya Audiovisual',
          supplierType: 'AV supplier',
          itemName: 'LED wall and sound system',
          directToVenue: true,
          note: '4m × 2.5m P2.6 LED wall with dual line-array speakers and wireless mics; load-in at 10:00 AM.',
          snapshot: {
            itemName: 'LED wall and sound system',
            vendorCompany: 'Hiraya Audiovisual',
            supplierType: 'AV supplier',
          },
          quantity: 1,
          optional: false,
          selected: true,
        },
      ],
    },
  };

  const silkyProject: Project = {
    id: 'evt-silky-23',
    status: 'approved',
    revision: 2,
    processedBy: actor,
    createdAt: '2026-12-02T03:00:00.000Z',
    updatedAt: '2026-12-04T09:15:00.000Z',
    approvedAt: '2026-12-04T09:15:00.000Z',
    approvalNote: 'Approved for Blush Garden 23rd birthday at Alabang garden pavilion; floral arch, canopy lighting, and table florals locked.',
    brief: {
      title: '23rd Birthday Silky Francisco',
      client: 'Silky Francisco',
      clientEmail: 'silky.francisco@example.ph',
      start: '2027-02-11T16:30',
      end: '2027-02-11T22:00',
      pax: 80,
      venue: 'Alabang garden pavilion',
      venueLocation: SEED_EVENT_VENUE_LOCATIONS['evt-silky-23'],
      theme: 'Blush Garden',
      estimatedBudget: 285000,
      notes: 'Blush Garden twilight dinner for 80 guests. 10 floral centerpieces and 16 lanterns along the pavilion tables; floral welcome arch at garden entry.',
      pins: [
        { id: 'pin-silky-1', title: 'Blush Garden', image: '/event-manager-images/garden.jpg', x: 6, y: 6, width: 300, rotation: -2 },
        { id: 'pin-silky-2', title: 'Pink rose bouquet', image: '/event-manager-images/cutouts/evtast-0001.webp', x: 48, y: 12, width: 180, rotation: 2 },
      ],
      requirements: [
        { assetId: 'evtast-0001', quantity: 10, manualQuantity: 10, boardQuantity: 1 },
        { assetId: 'evtast-0022', quantity: 16, manualQuantity: 16, boardQuantity: 0 },
      ],
      customItems: [
        {
          id: 'cust-silky-arch',
          name: 'Floral welcome arch',
          quantity: 1,
          dimensions: '2.6m H × 2.2m W × 0.5m D',
          materials: 'Powder-coated champagne aluminum arch frame, high-density floral foam cages, silk-and-fresh blush florals',
          colors: 'Blush Rose (#E8B4B8), Cream (#FAF3E8) & Sage (#7D8E74)',
          finish: 'Satin champagne frame with concealed greenery ties',
          instructions: 'Assemble two-piece arch with weighted lawn baseplates; hydrate floral foam 4 hours before venue load-in.',
          referenceImages: ['/event-manager-images/garden.jpg'],
        },
      ],
      rentals: [
        {
          id: 'rnt-silky-1',
          entryType: 'supplier',
          vendorId: 'sample-lighting',
          name: 'Sinag Stage Lighting',
          vendorName: 'Sinag Stage Lighting',
          supplierType: 'Lighting supplier',
          itemName: 'Clear canopy and festoon lights',
          directToVenue: true,
          note: '12m × 10m clear-span canopy with warm 2700K festoon string lighting rigged overhead.',
          snapshot: {
            itemName: 'Clear canopy and festoon lights',
            vendorCompany: 'Sinag Stage Lighting',
            supplierType: 'Lighting supplier',
          },
          quantity: 1,
          optional: false,
          selected: true,
        },
      ],
    },
  };

  const shunrennProject: Project = {
    id: 'evt-shunrenn-22',
    status: 'approved',
    revision: 2,
    processedBy: actor,
    createdAt: '2026-12-03T04:00:00.000Z',
    updatedAt: '2026-12-05T10:30:00.000Z',
    approvedAt: '2026-12-05T10:30:00.000Z',
    approvalNote: 'Approved for Retro Arcade 22nd birthday at Quezon City events loft; cocktail tables, display stands, arcade cabinets, and pixel-art photo wall confirmed.',
    brief: {
      title: '22nd Birthday Shunrenn Locaylocay',
      client: 'Shunrenn Locaylocay',
      clientEmail: 'shunrenn.locaylocay@example.ph',
      start: '2027-02-13T17:00',
      end: '2027-02-13T23:00',
      pax: 90,
      venue: 'Quezon City events loft',
      venueLocation: SEED_EVENT_VENUE_LOCATIONS['evt-shunrenn-22'],
      theme: 'Retro Arcade',
      estimatedBudget: 310000,
      notes: 'Retro Arcade evening party for 90 guests. 8 cocktail tables, 12 display stands for collectibles, two arcade cabinets, and pixel-art photo wall.',
      pins: [
        { id: 'pin-shunrenn-1', title: 'Retro Arcade', image: '/event-manager-images/birthday.jpg', x: 5, y: 6, width: 300, rotation: 1 },
        { id: 'pin-shunrenn-2', title: 'Display centerpiece', image: '/event-manager-images/cutouts/evtast-0010.webp', x: 46, y: 14, width: 180, rotation: -1 },
      ],
      requirements: [
        { assetId: 'evtast-0010', quantity: 8, manualQuantity: 8, boardQuantity: 1 },
        { assetId: 'evtast-0023', quantity: 12, manualQuantity: 12, boardQuantity: 0 },
      ],
      customItems: [
        {
          id: 'cust-shunrenn-photowall',
          name: 'Pixel-art photo wall',
          quantity: 1,
          dimensions: '2.4m H × 3.0m W × 0.4m D',
          materials: 'Modular birch plywood grid, UV-printed 8-bit pixel tiles, anodized aluminum cleat frame',
          colors: 'Charcoal (#1E1E24), Arcade Cyan (#22D3EE) & Neon Magenta (#EC4899)',
          finish: 'Matte UV-sealed laminate for flash-free photography',
          instructions: 'Number rear modular panels 1–6 for rapid loft elevator transport; include sandbagged rear A-frame braces.',
          referenceImages: ['/event-manager-images/birthday.jpg'],
        },
      ],
      rentals: [
        {
          id: 'rnt-shunrenn-1',
          entryType: 'supplier',
          vendorId: 'sample-equipment',
          name: 'Bayanihan Equipment Rentals',
          vendorName: 'Bayanihan Equipment Rentals',
          supplierType: 'Equipment rental supplier',
          itemName: 'Two arcade cabinets',
          directToVenue: true,
          note: '2 upright retro multi-game arcade cabinets with dedicated surge-protected 220V power strips.',
          snapshot: {
            itemName: 'Two arcade cabinets',
            vendorCompany: 'Bayanihan Equipment Rentals',
            supplierType: 'Equipment rental supplier',
          },
          quantity: 2,
          optional: false,
          selected: true,
        },
      ],
    },
  };

  const alexiaProject: Project = {
    id: 'evt-alexia-23',
    status: 'approved',
    revision: 2,
    processedBy: actor,
    createdAt: '2026-12-04T05:00:00.000Z',
    updatedAt: '2026-12-06T11:45:00.000Z',
    approvedAt: '2026-12-06T11:45:00.000Z',
    approvalNote: 'Approved for Silver & Lilac 23rd birthday at Makati ballroom; 15 table vases, 30 LED candles, dance floor & uplighting, and mirrored 23 backdrop confirmed.',
    brief: {
      title: '23rd Birthday Alexia Villaverde',
      client: 'Alexia Villaverde',
      clientEmail: 'alexia.villaverde@example.ph',
      start: '2027-10-27T18:30',
      end: '2027-10-27T23:59',
      pax: 120,
      venue: 'Makati ballroom',
      venueLocation: SEED_EVENT_VENUE_LOCATIONS['evt-alexia-23'],
      theme: 'Silver & Lilac',
      estimatedBudget: 420000,
      notes: 'Silver & Lilac formal celebration for 120 guests. 15 table vases and 30 LED candles across 15 banquet tables; mirrored 23 photo backdrop at foyer.',
      pins: [
        { id: 'pin-alexia-1', title: 'Silver & Lilac', image: '/event-manager-images/corporate.jpg', x: 6, y: 5, width: 300, rotation: -1 },
        { id: 'pin-alexia-2', title: 'Table vase', image: '/event-manager-images/cutouts/evtast-0021.webp', x: 47, y: 12, width: 180, rotation: 2 },
      ],
      requirements: [
        { assetId: 'evtast-0021', quantity: 15, manualQuantity: 15, boardQuantity: 1 },
        { assetId: 'evtast-0020', quantity: 30, manualQuantity: 30, boardQuantity: 0 },
      ],
      customItems: [
        {
          id: 'cust-alexia-backdrop',
          name: 'Mirrored 23 photo backdrop',
          quantity: 1,
          dimensions: '2.5m H × 3.2m W × 0.45m D',
          materials: 'Shatter-resistant silver mirror acrylic panels, lilac lacquer trim, steel perimeter frame',
          colors: 'Brushed Silver (#D4D4D8) & Soft Lilac (#C4B5FD)',
          finish: 'High-gloss protective film on mirror face (peel onsite after load-in)',
          instructions: 'Transport in foam-lined A-frame crate; keep protective mirror film intact until Makati ballroom setup is complete.',
          referenceImages: ['/event-manager-images/corporate.jpg'],
        },
      ],
      rentals: [
        {
          id: 'rnt-alexia-1',
          entryType: 'supplier',
          vendorId: 'sample-lighting',
          name: 'Sinag Stage Lighting',
          vendorName: 'Sinag Stage Lighting',
          supplierType: 'Lighting supplier',
          itemName: 'Dance floor and uplighting',
          directToVenue: true,
          note: '6m × 6m seamless white-silver dance floor with 16 wireless lilac/warm-white perimeter uplights.',
          snapshot: {
            itemName: 'Dance floor and uplighting',
            vendorCompany: 'Sinag Stage Lighting',
            supplierType: 'Lighting supplier',
          },
          quantity: 1,
          optional: false,
          selected: true,
        },
      ],
    },
  };

  return [
    {
      project: angeloProject,
      audit: [
        { actor, action: 'Client approval recorded', at: '2026-12-03T08:00:00.000Z', revision: 2 },
        { actor, action: 'Pitch created', at: '2026-12-01T02:00:00.000Z', revision: 1 },
      ],
    },
    {
      project: silkyProject,
      audit: [
        { actor, action: 'Client approval recorded', at: '2026-12-04T09:15:00.000Z', revision: 2 },
        { actor, action: 'Pitch created', at: '2026-12-02T03:00:00.000Z', revision: 1 },
      ],
    },
    {
      project: shunrennProject,
      audit: [
        { actor, action: 'Client approval recorded', at: '2026-12-05T10:30:00.000Z', revision: 2 },
        { actor, action: 'Pitch created', at: '2026-12-03T04:00:00.000Z', revision: 1 },
      ],
    },
    {
      project: alexiaProject,
      audit: [
        { actor, action: 'Client approval recorded', at: '2026-12-06T11:45:00.000Z', revision: 2 },
        { actor, action: 'Pitch created', at: '2026-12-04T05:00:00.000Z', revision: 1 },
      ],
    },
  ];
}

const read = (user: StudioUser): Record[] => {
  const primaryKey = storageKey(user);
  // Startup migration is the only importer of email-keyed pitches.
  const raw = localStorage.getItem(primaryKey);
  if (raw === null) {
    // Do not mask a failed migration with sample events.
    const lookup = currentAccountLookup();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(legacyNamespace + ':')) continue;
      const owner = resolveAccountByEmailUnambiguously(key.slice(legacyNamespace.length + 1), lookup);
      if (owner?.id === requireAccountId(user.accountId)) {
        throw new Error('Saved pitches could not be migrated. Check browser storage and reload.');
      }
    }
    const seeded = buildSeedRecords(user);
    localStorage.setItem(primaryKey, JSON.stringify(seeded));
    return seeded;
  }
  try {
    const parsed = JSON.parse(raw) as Record[];
    if (!Array.isArray(parsed)) throw new Error('Invalid pitch collection.');
    let changed = false;
    const backfilled = parsed.map((rec) => {
      const seedLoc = rec?.project?.id ? SEED_EVENT_VENUE_LOCATIONS[rec.project.id] : undefined;
      if (seedLoc && rec.project?.brief && !isVenueLocation(rec.project.brief.venueLocation)) {
        changed = true;
        return {
          ...rec,
          project: {
            ...rec.project,
            brief: {
              ...rec.project.brief,
              venueLocation: seedLoc,
            },
          },
        };
      }
      return rec;
    });
    if (changed) {
      localStorage.setItem(primaryKey, JSON.stringify(backfilled));
    }
    return backfilled;
  } catch {
    throw new Error('Saved pitches could not be loaded. Check browser storage and reload.');
  }
};

const write = (user: StudioUser, records: Record[]) =>
  verifiedStorageSetItem(localStorage, storageKey(user), JSON.stringify(records));

function boardStillReferenced(boardId: string, user: StudioUser): boolean {
  // A completed event can outlive its pitch, and seed IDs can be shared.
  if (opsStore.readOperationsStore().orderRequests.some(order =>
    opsStore.resolveOrderMoodBoardId(order) === boardId,
  )) return true;
  const lookup = currentAccountLookup();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (key.startsWith(legacyNamespace + ':')) {
      const email = normalizeEmailAddress(key.slice(legacyNamespace.length + 1));
      // A reused email can still have the deleting account's pre-migration backup.
      if (lookup.historicalByEmail.get(email)?.id === requireAccountId(user.accountId)) continue;
      const owner = resolveAccountByEmailUnambiguously(email, lookup);
      if (owner && localStorage.getItem(namespace + ':' + owner.id) !== null) continue;
    } else if (!key.startsWith(namespace + ':')) continue;
    try {
      const records: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (!Array.isArray(records) || records.some(record =>
        opsStore.getPitchBoardId(record?.project?.id) === boardId,
      )) return true;
    } catch {
      // Keep notes when another board's ownership cannot be checked.
      return true;
    }
  }
  return false;
}

/**
 * Recovers a saved venue pin from Event Manager `{ project, audit }` records
 * matched strictly by `projectId` or `eventId` (no title matching).
 */
export function findSavedProjectVenueLocation(lookup: {
  projectId?: string;
  eventId?: string;
}): VenueLocation | undefined {
  const candidateIds = new Set(
    [lookup.projectId, lookup.eventId]
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .map(id => id.trim()),
  );
  if (candidateIds.size === 0) return undefined;

  for (const handoff of pendingHandoffs.values()) {
    const project = handoff?.project;
    if (project && candidateIds.has(project.id) && isVenueLocation(project.brief?.venueLocation)) {
      return project.brief.venueLocation;
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const prefixes = [`${namespace}:`, `${legacyNamespace}:`];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !prefixes.some((p) => key.startsWith(p))) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const records = JSON.parse(raw) as Array<{ project?: Project; audit?: Audit[] }>;
        if (!Array.isArray(records)) continue;
        const matched = records.find(
          record =>
            typeof record?.project?.id === 'string' &&
            candidateIds.has(record.project.id.trim()),
        );
        if (matched?.project && isVenueLocation(matched.project.brief?.venueLocation)) {
          return matched.project.brief.venueLocation;
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }

  try {
    if (typeof sessionStorage !== 'undefined') {
      const handoffPrefixes = ['lumiere-approval-handoff-v2:', 'lumiere-approval-handoff-v1:'];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const key = sessionStorage.key(i);
        if (!key || !handoffPrefixes.some((p) => key.startsWith(p))) continue;
        const raw = sessionStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as { project?: Project } | null;
        if (
          parsed?.project &&
          typeof parsed.project.id === 'string' &&
          candidateIds.has(parsed.project.id.trim()) &&
          isVenueLocation(parsed.project.brief?.venueLocation)
        ) {
          return parsed.project.brief.venueLocation;
        }
      }
    }
  } catch {
    // Ignore sessionStorage read errors
  }

  return undefined;
}

export type PendingApprovalHandoff = {
  operationId?: string;
  ownerAccountId?: number;
  project: Project;
  auditEntry: Audit;
  eventManagerSaved: boolean;
  warehouseSaved: boolean;
};

export class ApprovalHandoffError extends Error {
  handoff: PendingApprovalHandoff;
  constructor(message: string, handoff: PendingApprovalHandoff) {
    super(message);
    this.name = 'ApprovalHandoffError';
    this.handoff = handoff;
  }
}

const pendingHandoffs = new Map<string, PendingApprovalHandoff>();
const handoffSessionKey = (user: StudioUser, projectId: string) => {
  return `lumiere-approval-handoff-v2:${requireAccountId(user.accountId)}:${projectId}`;
};

function savePendingHandoff(
  user: StudioUser,
  handoff: PendingApprovalHandoff,
  options?: { requirePersistence?: boolean },
) {
  const key = handoffSessionKey(user, handoff.project.id);
  const serialized = JSON.stringify(handoff);
  if (typeof localStorage !== 'undefined') {
    if (options?.requirePersistence) {
      verifiedStorageSetItem(localStorage, key, serialized);
    } else {
      try {
        verifiedStorageSetItem(localStorage, key, serialized);
      } catch {
        // Fallback to sessionStorage if localStorage is full/unavailable
      }
    }
  } else if (options?.requirePersistence) {
    throw new Error('Browser storage is unavailable. Unable to prepare approval recovery.');
  }
  pendingHandoffs.set(key, handoff);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, serialized);
    }
  } catch {
    // ignore sessionStorage quota failures
  }
}

function clearPendingHandoff(user: StudioUser, projectId: string) {
  const key = handoffSessionKey(user, projectId);
  pendingHandoffs.delete(key);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function getPendingApprovalHandoff(user: StudioUser, projectId: string): PendingApprovalHandoff | null {
  const key = handoffSessionKey(user, projectId);
  const inMem = pendingHandoffs.get(key);
  if (inMem) return inMem;
  try {
    const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    const sessionRaw = !localRaw && typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
    const raw = localRaw ?? sessionRaw;
    if (raw) {
      const parsed = JSON.parse(raw) as PendingApprovalHandoff;
      if (parsed?.project?.id === projectId) {
        pendingHandoffs.set(key, parsed);
        if (!localRaw && typeof localStorage !== 'undefined') {
          try {
            verifiedStorageSetItem(localStorage, key, raw);
          } catch {
            // ignore migration write failure
          }
        }
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function executeApprovalHandoff(user: StudioUser, handoff: PendingApprovalHandoff): Promise<Project> {
  const ownerAccountId = requireAccountId(user.accountId);
  if (handoff.ownerAccountId !== undefined && handoff.ownerAccountId !== ownerAccountId) {
    throw new Error('Only the event owner can resume this publication.');
  }
  if (getPendingCancellationHandoff(user, handoff.project.id)) {
    throw new Error('Cancellation is pending for this event. Approval publication skipped.');
  }
  const authCheck = opsStore.enforceOperationsAuthorization(
    opsStore.operationPolicy('fulfillment:handoff', 'event', 'publish approved event to warehouse', user),
    'retry',
  );
  if (!authCheck.ok) {
    throw new Error(authCheck.error);
  }

  const next: PendingApprovalHandoff = {
    ...handoff,
    ownerAccountId: handoff.ownerAccountId ?? ownerAccountId,
    operationId:
      handoff.operationId ?? `approval-handoff:${handoff.project.id}:${handoff.project.revision}`,
  };
  savePendingHandoff(user, next, { requirePersistence: true });

  const initialRecords = read(user);
  const initialExisting = initialRecords.find(r => r.project.id === next.project.id);
  if (initialExisting?.project.status === 'cancelled') {
    clearPendingHandoff(user, next.project.id);
    throw new Error('Cancelled events cannot be published to Warehouse.');
  }

  if (!next.eventManagerSaved) {
    if (next.project.status !== 'approved') {
      throw new Error('Only approved events can be published to Warehouse.');
    }
    try {
      if (initialExisting?.project.status === 'approved' && initialExisting.project.revision >= next.project.revision) {
        // Do not overwrite a newer persisted Event Manager approval with a stale pending handoff
        next.project = initialExisting.project;
        next.operationId = `approval-handoff:${next.project.id}:${next.project.revision}`;
        next.eventManagerSaved = true;
      } else {
        const remaining = initialRecords.filter(r => r.project.id !== next.project.id);
        const alreadyHasAudit = (initialExisting?.audit ?? []).some(
          a => a.at === next.auditEntry.at && a.revision === next.auditEntry.revision,
        );
        const nextAudit = alreadyHasAudit
          ? initialExisting!.audit
          : [next.auditEntry, ...(initialExisting?.audit ?? [])];
        write(user, [{ project: next.project, audit: nextAudit }, ...remaining]);
        next.eventManagerSaved = true;
      }
      savePendingHandoff(user, next);
    } catch {
      next.eventManagerSaved = false;
    }
  } else {
    if (!initialExisting || initialExisting.project.status !== 'approved') {
      throw new Error('Only approved events can be published to Warehouse.');
    }
    if (initialExisting.project.revision > next.project.revision) {
      next.project = initialExisting.project;
      next.operationId = `approval-handoff:${next.project.id}:${next.project.revision}`;
    }
  }

  let warehouseErrorMessage = '';
  if (!next.warehouseSaved) {
    try {
      const hadWarning = Boolean(opsStore.getOperationsPersistenceWarning?.());
      if (hadWarning && opsStore.retryPersistOperationsStore) {
        const retryRes = await opsStore.retryPersistOperationsStore();
        if (!retryRes.ok || opsStore.getOperationsPersistenceWarning?.()) {
          next.warehouseSaved = false;
        }
      }
      if (!opsStore.getOperationsPersistenceWarning?.()) {
        const authStore = opsStore.readAuthoritativeOperationsStore();
        if (!authStore.ok) {
          warehouseErrorMessage = authStore.error;
          next.warehouseSaved = false;
        } else {
          const existingOrder = authStore.state.orderRequests.find(
            o => o.eventId === next.project.id,
          );
          const relation = opsStore.compareWarehouseOrderRevision(
            next.project.revision,
            existingOrder,
          );
          if (
            relation === 'matches' &&
            opsStore.isWarehouseOrderSynchronizedWithProject(
              existingOrder,
              next.project,
              authStore.state.fabricationJobs,
            )
          ) {
            next.warehouseSaved = !opsStore.getOperationsPersistenceWarning?.();
          } else if (relation === 'warehouse_newer') {
            warehouseErrorMessage = `Warehouse order ${existingOrder?.id ?? next.project.id} already has newer revision ${existingOrder?.revisionAtApproval} (cannot overwrite with revision ${next.project.revision}).`;
            next.warehouseSaved = false;
          } else {
            await opsStore.publishApprovedEventToWarehouse(next.project, user);
            const verifyStore = opsStore.readAuthoritativeOperationsStore();
            if (!verifyStore.ok) {
              warehouseErrorMessage = verifyStore.error;
              next.warehouseSaved = false;
            } else {
              const savedOrder = verifyStore.state.orderRequests.find(
                o => o.eventId === next.project.id,
              );
              const verifiedSynchronized = opsStore.isWarehouseOrderSynchronizedWithProject(
                savedOrder,
                next.project,
                verifyStore.state.fabricationJobs,
              );
              const hasPersistenceWarning = Boolean(
                opsStore.getOperationsPersistenceWarning?.(),
              );
              next.warehouseSaved = !hasPersistenceWarning && verifiedSynchronized;
              if (!next.warehouseSaved && !warehouseErrorMessage) {
                warehouseErrorMessage = 'Warehouse revision verification failed after publication.';
              }
            }
          }
        }
      } else {
        next.warehouseSaved = false;
      }
    } catch (err) {
      warehouseErrorMessage = err instanceof Error ? err.message : '';
      next.warehouseSaved = false;
    }
  }

  if (next.eventManagerSaved && next.warehouseSaved) {
    clearPendingHandoff(user, next.project.id);
    return next.project;
  }

  savePendingHandoff(user, next);
  const msg = warehouseErrorMessage
    ? warehouseErrorMessage
    : !next.eventManagerSaved && !next.warehouseSaved
      ? 'Approval and Warehouse order could not be saved.'
      : !next.eventManagerSaved
        ? 'Warehouse order saved. Event approval is still pending.'
        : 'Approval saved. Warehouse publication is still pending.';
  throw new ApprovalHandoffError(msg, next);
}

export async function resumePendingPublication(user: StudioUser, projectId: string, revision: number) {
  const ownerAccountId = requireAccountId(user.accountId);
  if (getPendingCancellationHandoff(user, projectId)) return;
  const current = read(user).find(r => r.project.id === projectId)?.project;
  if (current?.status !== 'approved' || current.revision !== revision) return;
  const pending = getPendingApprovalHandoff(user, projectId);
  if (!pending) return;
  if (pending.ownerAccountId !== undefined && pending.ownerAccountId !== ownerAccountId) {
    throw new Error('Only the event owner can resume this publication.');
  }
  if (pending.project.id !== projectId || pending.project.revision !== revision) return;

  const authCheck = opsStore.enforceOperationsAuthorization(
    opsStore.operationPolicy('fulfillment:handoff', 'event', 'publish approved event to warehouse', user),
    'retry',
  );
  if (!authCheck.ok) {
    throw new Error(authCheck.error);
  }

  const hasWarning = Boolean(opsStore.getOperationsPersistenceWarning?.());
  const authStore = opsStore.readAuthoritativeOperationsStore();
  if (authStore.ok && !hasWarning) {
    const existingOrder = authStore.state.orderRequests.find(o => o.eventId === projectId);
    if (
      opsStore.isWarehouseOrderSynchronizedWithProject(
        existingOrder,
        current,
        authStore.state.fabricationJobs,
      )
    ) {
      clearPendingHandoff(user, projectId);
      return current;
    }
  }

  return executeApprovalHandoff(user, {
    ...pending,
    project: current,
    eventManagerSaved: true,
    warehouseSaved: false,
  });
}
const overlaps = (a: Brief, b: Brief, buffer = 0) =>
  Date.parse(a.start) - buffer < Date.parse(b.end) + buffer &&
  Date.parse(b.start) - buffer < Date.parse(a.end) + buffer;

function availability(brief: Brief, bookings: Project[]): Availability[] {
  const overlapping = bookings.filter(project => overlaps(brief, project.brief, day));
  const ops = opsStore.readOperationsStore?.();
  const invMap = new Map(
    (ops?.inventory ?? []).map(item => [item.assetId, item] as const),
  );
  const orderMap = new Map(
    (ops?.orderRequests ?? []).map(order => [order.eventId, order] as const),
  );
  return brief.requirements.map(({ assetId, quantity }) => {
    const invItem = invMap.get(assetId);
    const stock =
      invItem !== undefined
        ? Math.max(0, Number(invItem.availableStock ?? invItem.totalStock) || 0)
        : (assets.find(asset => asset.id === assetId)?.stock ?? 0);
    const reserved = overlapping.reduce((sum, project) => {
      const bookedQty = project.brief.requirements.find(item => item.assetId === assetId)?.quantity ?? 0;
      if (bookedQty <= 0) return sum;
      const order = orderMap.get(project.id);
      const deductedByWarehouse =
        order && !order.warehouseClosed
          ? Math.max(0, order.stockLines?.find(line => line.assetId === assetId)?.allocatedQty ?? 0)
          : 0;
      return sum + Math.max(0, bookedQty - deductedByWarehouse);
    }, 0);
    const available = Math.max(0, stock - reserved);
    return { assetId, available, requested: quantity, deficit: Math.max(0, quantity - available) };
  });
}

export async function previewAudit(user: StudioUser, id: string): Promise<Audit[]> {
  return read(user).find(record => record.project.id === id)?.audit ?? [];
}

export async function previewReferences(query: string) {
  const needle = query.trim().toLowerCase();
  return [
    ...themes.map(theme => ({ title: theme.name, image: theme.image, keywords: theme.category })),
    ...assets.map(asset => ({ title: asset.name, image: asset.image, keywords: asset.category })),
  ].filter(item => `${item.title} ${item.keywords}`.toLowerCase().includes(needle))
    .map(({ title, image }) => ({ title, image, source: '' }));
}

export function previewStudio(user: StudioUser): Promise<Project[]>;
export function previewStudio(user: StudioUser, body: Extract<Action, { action: 'availability' }>): Promise<Availability[]>;
export function previewStudio(user: StudioUser, body: Extract<Action, { action: 'save' | 'approve' }>): Promise<Project>;
export function previewStudio(user: StudioUser, body: Extract<Action, { action: 'delete' }>): Promise<void>;
export async function previewStudio(user: StudioUser, body?: Action): Promise<Project[] | Project | Availability[] | void> {
  const records = read(user);
  if (!body) {
    return records
      .filter(record => record.project.status !== 'cancelled')
      .map(record => record.project);
  }
  if (body.action === 'save' && !body.id && body.eventId && records.some(record => record.project.id === body.eventId)) {
    throw new Error('This pitch has already been saved. Reopen its latest revision.');
  }

  const existing = records.find(record => record.project.id === body.id);
  const bookings = records.map(record => record.project)
    .filter(project => project.status === 'approved' && project.id !== body.id);
  if (body.action === 'availability') return availability(body.brief, bookings);

  // D01 #4 & Scenario 9: Idempotent repeat/retry of Record Client Approval resolves to the same request
  if (body.action === 'approve' && existing?.project.status === 'approved') {
    const opsWarning = Boolean(opsStore.getOperationsPersistenceWarning?.());
    const authStore = opsStore.readAuthoritativeOperationsStore();
    const existingOrder = authStore.ok
      ? authStore.state.orderRequests.find(o => o.eventId === existing.project.id)
      : undefined;
    if (
      !opsWarning &&
      authStore.ok &&
      opsStore.isWarehouseOrderSynchronizedWithProject(
        existingOrder,
        existing.project,
        authStore.state.fabricationJobs,
      )
    ) {
      clearPendingHandoff(user, existing.project.id);
      return existing.project;
    }
    const auditEntry = existing.audit[0] ?? {
      actor: user.name,
      action: 'Client approval recorded',
      at: existing.project.approvedAt || new Date().toISOString(),
      revision: existing.project.revision,
    };
    return executeApprovalHandoff(user, {
      project: existing.project,
      auditEntry,
      eventManagerSaved: true,
      warehouseSaved: false,
    });
  }

  if (body.id && (!existing || existing.project.revision !== body.revision)) {
    throw new Error('The pitch changed. Reload and review its latest revision.');
  }
  if (existing?.project.status === 'approved') {
    if (body.action === 'delete' && hasEventEnded(existing.project.brief.end)) {
      // Ended approved events can be removed from Event Manager while preserving Warehouse records and audit history.
    } else {
      throw new Error(
        body.action === 'delete'
          ? 'Approved events must be cancelled before deletion.'
          : 'Approved events are read-only.',
      );
    }
  }

  const remaining = records.filter(record => record !== existing);
  if (body.action === 'delete') {
    write(user, remaining);
    if (existing) {
      const boardId = opsStore.getPitchBoardId(existing.project.id);
      try {
        if (boardId && !boardStillReferenced(boardId, user)) removeDeletedPitchNotes(boardId);
      } catch {
        write(user, records);
        throw new Error('Could not remove the board comments. The pitch was restored.');
      }
      await recordWorkflowAuditCoordinated({
        actor: { accountId: user.accountId, email: user.email, name: user.name, role: 'Event Manager' },
        fallbackRole: 'Event Manager',
        action: 'Pitch deleted',
        target: { type: 'pitch', id: existing.project.id, label: `${existing.project.brief.title || 'Untitled pitch'} (${existing.project.id})` },
        description: `Deleted pitch "${existing.project.brief.title || 'Untitled pitch'}" (status: ${existing.project.status}, rev ${existing.project.revision}).`,
        operationId: `em-delete:${existing.project.id}`,
        requirePersistence: true,
      });
    }
    return;
  }

  const now = new Date().toISOString();
  let project: Project;
  let action: string;
  if (body.action === 'save') {
    const budgetError = validateBudget(body.brief.estimatedBudget);
    if (budgetError) throw new Error(budgetError);
    const startDate = datePart(body.brief.start);
    const endDate = datePart(body.brief.end);
    const scheduling = computeEventSchedulingBuffer({
      eventId: existing?.project.id,
      requirements: body.brief.requirements,
      customItems: body.brief.customItems,
      replenishments: body.brief.replenishments,
      rentals: body.brief.rentals,
    });
    if (
      startDate &&
      (!existing || body.brief.start !== existing.project.brief.start) &&
      startDate < scheduling.minStartDateKey
    ) {
      throw new Error(
        `Start date must be at least ${scheduling.bufferDays} days from today (${scheduling.minStartDateKey}).`,
      );
    }
    if (startDate && endDate && endDate < startDate) {
      throw new Error('End date cannot precede start date.');
    }
    project = {
      id: existing?.project.id ?? body.eventId ?? crypto.randomUUID(),
      brief: body.brief,
      status: body.status === 'ready' ? 'ready' : 'draft',
      revision: (existing?.project.revision ?? 0) + 1,
      processedBy: existing?.project.processedBy ?? user.name,
      createdAt: existing?.project.createdAt ?? now,
      updatedAt: now,
    };
    project.brief = withStockState(project.brief, availability(project.brief, bookings), project.id);
    action = existing ? 'Pitch revised' : 'Pitch created';
  } else {
    if (!existing) throw new Error('Save the pitch before recording approval.');
    const brief = existing.project.brief;
    const note = body.approvalNote.trim();
    if (!brief.pins.length || !note) throw new Error('Add a mood board and an approval note first.');
    const startDate = datePart(brief.start);
    const endDate = datePart(brief.end);
    if (!startDate) {
      throw new Error('Set an event start date before recording approval.');
    }
    if (isEventStartBlockedInManila(brief.start)) {
      throw new Error('Cannot approve an event that has already started or is in the past.');
    }
    if (endDate && endDate < startDate) {
      throw new Error('End date cannot precede start date.');
    }
    const venue = brief.venue.trim().toLowerCase();
    if (bookings.some(booking => booking.brief.venue.trim().toLowerCase() === venue && overlaps(brief, booking.brief))) {
      throw new Error('That venue already has an approved event at this time.');
    }
    if (unconfirmedStockWarnings(brief, availability(brief, bookings)).length > 0) {
      throw new Error('Confirm replenishment requests for affected assets before recording approval.');
    }
    const approvalChecks: ApprovalCheckRecord[] =
      body.approvalChecks && body.approvalChecks.length > 0
        ? body.approvalChecks.map((check) => ({ ...check }))
        : [
          { label: 'Client brief is complete', ok: true, step: 0 },
          { label: 'Mood board has at least one pin', ok: brief.pins.length > 0, step: 1 },
          { label: 'Asset plan lists at least one item', ok: brief.requirements.length > 0, step: 2 },
          {
            label: 'Stock covers every item or replenishment is requested',
            ok:
              brief.requirements.length > 0 &&
              unconfirmedStockWarnings(brief, availability(brief, bookings)).length === 0,
            step: 2,
          },
        ];
    project = { ...existing.project, status: 'approved', revision: existing.project.revision + 1, updatedAt: now, approvedAt: now, approvalNote: note, approvalChecks };
    action = 'Client approval recorded';
    const entry = { actor: user.name, action, at: now, revision: project.revision };
    const approved = await executeApprovalHandoff(user, {
      project,
      auditEntry: entry,
      eventManagerSaved: false,
      warehouseSaved: false,
    });
    await recordWorkflowAuditCoordinated({
      actor: { accountId: user.accountId, email: user.email, name: user.name, role: 'Event Manager' },
      fallbackRole: 'Event Manager',
      action: 'Pitch approved',
      target: { type: 'pitch', id: approved.id, label: `${approved.brief.title || 'Untitled pitch'} (${approved.id})` },
      description: `Recorded client approval for pitch "${approved.brief.title || 'Untitled pitch'}" (rev ${approved.revision}).`,
      changes: [{ field: 'status', from: existing.project.status, to: 'approved' }],
      operationId: `em-approve:${approved.id}:${approved.revision}`,
      requirePersistence: true,
    });
    return approved;
  }
  const entry = { actor: user.name, action, at: now, revision: project.revision };
  write(user, [{ project, audit: [entry, ...(existing?.audit ?? [])] }, ...remaining]);
  await recordWorkflowAuditCoordinated({
    actor: { email: user.email, name: user.name, role: 'Event Manager' },
    fallbackRole: 'Event Manager',
    action: existing ? 'Pitch updated' : 'Pitch created',
    target: { type: 'pitch', id: project.id, label: `${project.brief.title || 'Untitled pitch'} (${project.id})` },
    description: `${existing ? 'Updated' : 'Created'} pitch "${project.brief.title || 'Untitled pitch'}" (${project.status}, rev ${project.revision}).`,
    operationId: `em-save:${project.id}:${project.revision}`,
    requirePersistence: true,
  });
  return project;
}

export type PendingCancellationHandoff = {
  operationId?: string
  ownerAccountId?: number
  projectId: string
  reason: string
  cancelledProject: Project
  auditEntry: Audit
  warehouseCancelled: boolean
  eventManagerSaved: boolean
}

export class CancellationHandoffError extends Error {
  handoff: PendingCancellationHandoff
  constructor(message: string, handoff: PendingCancellationHandoff) {
    super(message)
    this.name = 'CancellationHandoffError'
    this.handoff = handoff
  }
}

const pendingCancellations = new Map<string, PendingCancellationHandoff>()
const cancelSessionKey = (user: StudioUser, projectId: string) => {
  return `lumiere-cancel-handoff-v2:${requireAccountId(user.accountId)}:${projectId}`
}

function savePendingCancellation(
  user: StudioUser,
  handoff: PendingCancellationHandoff,
  options?: { requirePersistence?: boolean },
) {
  const key = cancelSessionKey(user, handoff.projectId)
  const serialized = JSON.stringify(handoff)
  if (typeof localStorage !== 'undefined') {
    if (options?.requirePersistence) {
      verifiedStorageSetItem(localStorage, key, serialized)
    } else {
      try {
        verifiedStorageSetItem(localStorage, key, serialized)
      } catch {
        // Fallback to sessionStorage if localStorage is full/unavailable
      }
    }
  } else if (options?.requirePersistence) {
    throw new Error('Browser storage is unavailable. Unable to prepare cancellation recovery.')
  }
  pendingCancellations.set(key, handoff)
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, serialized)
    }
  } catch {
    // ignore
  }
}

export function getPendingCancellationHandoff(
  user: StudioUser,
  projectId: string,
): PendingCancellationHandoff | null {
  const key = cancelSessionKey(user, projectId)
  const mem = pendingCancellations.get(key)
  if (mem) return mem
  try {
    const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    const sessionRaw = !localRaw && typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null
    const raw = localRaw ?? sessionRaw
    if (!raw) return null
    const parsed = JSON.parse(raw) as PendingCancellationHandoff
    if (!parsed || parsed.projectId !== projectId) return null
    pendingCancellations.set(key, parsed)
    if (!localRaw && typeof localStorage !== 'undefined') {
      try {
        verifiedStorageSetItem(localStorage, key, raw)
      } catch {
        // ignore migration write failure
      }
    }
    return parsed
  } catch {
    return null
  }
}

function clearPendingCancellation(user: StudioUser, projectId: string) {
  const key = cancelSessionKey(user, projectId)
  pendingCancellations.delete(key)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
    }
  } catch {
    // ignore
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(key)
    }
  } catch {
    // ignore
  }
}

async function executeCancellationHandoff(
  user: StudioUser,
  handoff: PendingCancellationHandoff,
): Promise<Project> {
  const ownerAccountId = requireAccountId(user.accountId)
  if (handoff.ownerAccountId !== undefined && handoff.ownerAccountId !== ownerAccountId) {
    throw new Error('Only the event owner can resume this cancellation.')
  }
  const existingRecord = read(user).find(r => r.project.id === handoff.projectId)
  const next: PendingCancellationHandoff = {
    ...handoff,
    ownerAccountId: handoff.ownerAccountId ?? ownerAccountId,
    operationId:
      handoff.operationId ?? `cancel-handoff:${handoff.projectId}:${handoff.cancelledProject.revision}`,
    eventManagerSaved:
      handoff.eventManagerSaved || existingRecord?.project.status === 'cancelled',
    cancelledProject:
      existingRecord?.project.status === 'cancelled'
        ? existingRecord.project
        : handoff.cancelledProject,
  }
  savePendingCancellation(user, next, { requirePersistence: true })

  // 1. Cancel linked Warehouse order & release stock reservations (idempotent)
  if (!next.warehouseCancelled) {
    try {
      const hadWarning = Boolean(opsStore.getOperationsPersistenceWarning?.())
      if (hadWarning && opsStore.retryPersistOperationsStore) {
        await opsStore.retryPersistOperationsStore()
      }
      if (!opsStore.getOperationsPersistenceWarning?.()) {
        const whRes = await opsStore.cancelApprovedEventInWarehouse(
          next.projectId,
          { accountId: user.accountId ?? undefined, name: user.name || 'Event Manager', email: user.email },
          next.reason,
        )
        if (!whRes.ok) {
          throw new Error(whRes.error)
        }
        const hasPersistenceWarning = Boolean(opsStore.getOperationsPersistenceWarning?.())
        next.warehouseCancelled = !hasPersistenceWarning
        if (next.warehouseCancelled) {
          savePendingCancellation(user, next)
        }
      } else {
        next.warehouseCancelled = false
      }
    } catch (err) {
      if (
        err instanceof Error &&
        !/storage|persist|quota/i.test(err.message)
      ) {
        throw err
      }
      next.warehouseCancelled = false
    }
  }

  // 2. Mark Event Manager project as cancelled while preserving audit history
  if (!next.eventManagerSaved) {
    try {
      const currentRecords = read(user)
      const existing = currentRecords.find(r => r.project.id === next.projectId)
      if (!existing) {
        next.eventManagerSaved = true
      } else if (existing.project.status === 'cancelled') {
        next.cancelledProject = existing.project
        next.eventManagerSaved = true
      } else {
        const remaining = currentRecords.filter(r => r.project.id !== next.projectId)
        const alreadyHasAudit = existing.audit.some(
          a =>
            a.at === next.auditEntry.at &&
            a.revision === next.auditEntry.revision &&
            a.action === next.auditEntry.action,
        )
        const nextAudit = alreadyHasAudit ? existing.audit : [next.auditEntry, ...existing.audit]
        write(user, [{ project: next.cancelledProject, audit: nextAudit }, ...remaining])
        next.eventManagerSaved = true
      }
    } catch {
      next.eventManagerSaved = false
    }
  }

  if (next.warehouseCancelled && next.eventManagerSaved) {
    clearPendingCancellation(user, next.projectId)
    return next.cancelledProject
  }

  savePendingCancellation(user, next)
  const msg = !next.warehouseCancelled && !next.eventManagerSaved
    ? 'Cancellation failed: neither Warehouse reservations nor Event Manager record could be saved. Retry cancellation.'
    : !next.warehouseCancelled
      ? 'Cancellation incomplete: Event Manager record updated, but Warehouse reservation release failed to save. Retry cancellation.'
      : 'Cancellation incomplete: Warehouse reservations released, but Event Manager record could not be saved to browser storage. Retry cancellation.'
  throw new CancellationHandoffError(msg, next)
}

export async function cancelApprovedProject(
  user: StudioUser,
  projectId: string,
  reason: string,
): Promise<Project> {
  const cleanReason = reason.trim()
  if (!cleanReason) {
    throw new Error('Enter a cancellation reason before confirming.')
  }

  const pending = getPendingCancellationHandoff(user, projectId)
  if (pending) {
    return executeCancellationHandoff(user, pending)
  }

  const existing = read(user).find(r => r.project.id === projectId)
  if (!existing) throw new Error('Event record not found.')
  if (existing.project.status === 'cancelled') {
    const whRes = await opsStore.cancelApprovedEventInWarehouse(
      projectId,
      { accountId: user.accountId ?? undefined, name: user.name || 'Event Manager', email: user.email },
      cleanReason,
    )
    if (!whRes.ok) throw new Error(whRes.error)
    return existing.project
  }
  if (existing.project.status !== 'approved') {
    throw new Error('Only approved events can be cancelled through this action.')
  }

  const evalRes = opsStore.evaluateApprovedEventCancellation(
    opsStore.readOperationsStore(),
    projectId,
  )
  if (!evalRes.canCancel) {
    throw new Error(
      evalRes.reason || 'Event cannot be cancelled due to downstream Warehouse activity.',
    )
  }

  const now = new Date().toISOString()
  const cancelledProject: Project = {
    ...existing.project,
    status: 'cancelled',
    updatedAt: now,
  }
  const auditEntry: Audit = {
    actor: user.name || 'Event Manager',
    action: `Approved event cancelled: ${cleanReason}`,
    at: now,
    revision: existing.project.revision,
  }

  return executeCancellationHandoff(user, {
    projectId,
    reason: cleanReason,
    cancelledProject,
    auditEntry,
    warehouseCancelled: false,
    eventManagerSaved: false,
  })
}

export async function retryCancellationHandoff(
  user: StudioUser,
  projectId: string,
): Promise<Project> {
  const pending = getPendingCancellationHandoff(user, projectId)
  if (!pending) {
    throw new Error('No pending cancellation found to retry.')
  }
  return executeCancellationHandoff(user, pending)
}
