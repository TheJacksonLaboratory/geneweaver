import { TestBed } from '@angular/core/testing';

import {
  BASKET_LIMIT,
  BASKET_STORAGE_KEY,
  BasketService,
  parseStoredBasket,
  toBasketGeneSet,
} from './basket.service';

describe('BasketService (G3-790)', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  const fresh = () => TestBed.inject(BasketService);

  it('starts empty', () => {
    const basket = fresh();
    expect(basket.count()).toBe(0);
    expect(basket.genesets()).toEqual([]);
  });

  it('adds gene sets once each, in the order picked', () => {
    const basket = fresh();
    expect(basket.add({ id: 2, name: 'B' })).toEqual({ added: 1, refused: 0 });
    expect(basket.add([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 1, name: 'A' }])).toEqual({
      added: 1,
      refused: 0,
    });
    expect(basket.ids()).toEqual([2, 1]);
    expect(basket.has(1)).toBe(true);
    expect(basket.has(3)).toBe(false);
  });

  it('survives a reload: a new service reads what the last one stored', () => {
    fresh().add([{ id: 5, name: 'E', species_id: 2 }]);
    TestBed.resetTestingModule();
    expect(fresh().genesets()).toEqual([{ id: 5, name: 'E', species_id: 2 }]);
  });

  it('keeps only its own fields of a search row', () => {
    expect(
      toBasketGeneSet({
        id: 1,
        name: 'A',
        count: 10,
        publication_title: 'not kept',
        matched_genes: [],
        abbreviation: undefined,
      } as never),
    ).toEqual({ id: 1, name: 'A', count: 10 });
  });

  it('removes, toggles and clears', () => {
    const basket = fresh();
    basket.add([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]);
    basket.remove([1, 3]);
    expect(basket.ids()).toEqual([2]);
    expect(basket.toggle({ id: 2, name: 'B' })).toBe(false);
    expect(basket.toggle({ id: 4, name: 'D' })).toBe(true);
    expect(basket.ids()).toEqual([4]);
    basket.clear();
    expect(basket.count()).toBe(0);
    expect(JSON.parse(localStorage.getItem(BASKET_STORAGE_KEY) ?? 'null')).toEqual([]);
  });

  it(`holds at most ${BASKET_LIMIT}, and says how many did not fit`, () => {
    const basket = fresh();
    const many = Array.from({ length: BASKET_LIMIT + 5 }, (_, i) => ({ id: i + 1, name: `G${i + 1}` }));
    expect(basket.add(many)).toEqual({ added: BASKET_LIMIT, refused: 5 });
    expect(basket.add({ id: 99999, name: 'late' })).toEqual({ added: 0, refused: 1 });
    expect(basket.count()).toBe(BASKET_LIMIT);
  });

  it('follows a change made in another tab', () => {
    const basket = fresh();
    const value = JSON.stringify([{ id: 9, name: 'I' }]);
    window.dispatchEvent(new StorageEvent('storage', { key: BASKET_STORAGE_KEY, newValue: value }));
    expect(basket.ids()).toEqual([9]);
    window.dispatchEvent(new StorageEvent('storage', { key: 'something.else', newValue: '[]' }));
    expect(basket.ids()).toEqual([9]);
  });

  it.each([
    ['nothing stored', null],
    ['not JSON', '{oops'],
    ['not a list', '{"id": 1}'],
  ])('reads %s as an empty basket', (_, raw) => {
    expect(parseStoredBasket(raw)).toEqual([]);
  });

  it('drops stored entries that are not gene sets, and repeats', () => {
    const raw = JSON.stringify([{ id: 1, name: 'A' }, { id: 0 }, { id: 'x' }, null, { id: 1, name: 'A' }, { id: 2 }]);
    expect(parseStoredBasket(raw)).toEqual([
      { id: 1, name: 'A' },
      { id: 2, name: 'GS2' },
    ]);
  });

  it('still works when the browser refuses storage', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const basket = fresh();
    expect(basket.add({ id: 1, name: 'A' }).added).toBe(1);
    expect(basket.ids()).toEqual([1]);
    setItem.mockRestore();
  });
});
