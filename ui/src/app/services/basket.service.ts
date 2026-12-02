import { Injectable, computed, signal } from '@angular/core';

import { GeneSet } from '../models/gene-set';

/**
 * A gene set as the basket keeps it: enough to list it and to label it in the Analyze picker
 * without fetching it again. The gene set itself is always read afresh from the API.
 */
export type BasketGeneSet = Pick<GeneSet, 'id' | 'name'> &
  Partial<
    Pick<
      GeneSet,
      'abbreviation' | 'species_id' | 'curation_id' | 'count' | 'score_type' | 'threshold' | 'description'
    >
  >;

/** The most a basket holds: what one API request takes (`MAX_GENESETS` in the API). */
export const BASKET_LIMIT = 1000;

/** Versioned, so a change of shape can start an empty basket rather than misread an old one. */
export const BASKET_STORAGE_KEY = 'gw.basket.v1';

const FIELDS = [
  'id',
  'name',
  'abbreviation',
  'species_id',
  'curation_id',
  'count',
  'score_type',
  'threshold',
  'description',
] as const;

/** Only the basket's own fields of a gene set, so a search row's extras are not stored. */
export function toBasketGeneSet(geneset: BasketGeneSet): BasketGeneSet {
  const kept: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const value = (geneset as Record<string, unknown>)[field];
    if (value !== undefined && value !== null) {
      kept[field] = value;
    }
  }
  return kept as BasketGeneSet;
}

/** What was stored, if it reads as a basket; anything else is an empty basket. */
export function parseStoredBasket(raw: string | null): BasketGeneSet[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<number>();
    return parsed
      .filter(
        (item): item is BasketGeneSet =>
          !!item &&
          typeof item === 'object' &&
          Number.isInteger((item as BasketGeneSet).id) &&
          (item as BasketGeneSet).id > 0 &&
          !seen.has((item as BasketGeneSet).id) &&
          !!seen.add((item as BasketGeneSet).id),
      )
      .map((item) => toBasketGeneSet({ ...item, name: String(item.name ?? `GS${item.id}`) }))
      .slice(0, BASKET_LIMIT);
  } catch {
    return [];
  }
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined; // Blocked site data, or no DOM.
  }
}

/**
 * The gene sets a user has picked while browsing, to analyse or save as a project (G3-790).
 *
 * Kept in the browser, as legacy kept its selection in the session: it survives moving
 * between pages and reloading, and is shared by this site's tabs (a change in one shows in
 * the others). It is the user's working selection, not a record -- a project is the saved
 * kind -- so it needs no sign-in, and signing out does not empty it.
 *
 * Signals, so every view showing it (the count in the header, a row's toggle, the basket
 * page) updates when it changes, without zone.js.
 */
@Injectable({ providedIn: 'root' })
export class BasketService {
  private readonly items = signal<BasketGeneSet[]>(parseStoredBasket(this.read()));

  readonly genesets = this.items.asReadonly();
  readonly count = computed(() => this.items().length);
  readonly ids = computed(() => this.items().map((geneset) => geneset.id));
  private readonly idSet = computed(() => new Set(this.ids()));

  constructor() {
    try {
      globalThis.addEventListener?.('storage', (event: StorageEvent) => {
        if (event.key === BASKET_STORAGE_KEY) {
          this.items.set(parseStoredBasket(event.newValue));
        }
      });
    } catch {
      // No window: nothing to keep in step with.
    }
  }

  has(id: number): boolean {
    return this.idSet().has(id);
  }

  /**
   * Add gene sets not already in the basket, up to `BASKET_LIMIT`.
   *
   * @returns how many were added, and how many did not fit.
   */
  add(genesets: BasketGeneSet | BasketGeneSet[]): { added: number; refused: number } {
    const incoming = Array.isArray(genesets) ? genesets : [genesets];
    const current = this.items();
    const present = new Set(current.map((geneset) => geneset.id));
    const fresh = incoming.filter((geneset) => !present.has(geneset.id) && !!present.add(geneset.id));
    const room = Math.max(BASKET_LIMIT - current.length, 0);
    const kept = fresh.slice(0, room).map(toBasketGeneSet);
    if (kept.length) {
      this.write([...current, ...kept]);
    }
    return { added: kept.length, refused: fresh.length - kept.length };
  }

  remove(ids: number | number[]): void {
    const gone = new Set(Array.isArray(ids) ? ids : [ids]);
    const kept = this.items().filter((geneset) => !gone.has(geneset.id));
    if (kept.length !== this.items().length) {
      this.write(kept);
    }
  }

  /** Add the gene set if it is not in the basket, remove it if it is; whether it is now in. */
  toggle(geneset: BasketGeneSet): boolean {
    if (this.has(geneset.id)) {
      this.remove(geneset.id);
      return false;
    }
    return this.add(geneset).added === 1;
  }

  clear(): void {
    this.write([]);
  }

  private read(): string | null {
    try {
      return storage()?.getItem(BASKET_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private write(genesets: BasketGeneSet[]): void {
    this.items.set(genesets);
    try {
      storage()?.setItem(BASKET_STORAGE_KEY, JSON.stringify(genesets));
    } catch {
      // Storage full or blocked: the basket still works for this visit.
    }
  }
}
