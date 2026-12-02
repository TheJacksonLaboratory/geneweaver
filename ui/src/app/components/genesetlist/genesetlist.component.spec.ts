import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GeneSetListComponent } from './genesetlist.component';
import { CommonModule } from '@angular/common';
import { TableModule } from "primeng/table";
import { TagModule } from "primeng/tag";
import { Button } from "primeng/button";
import { TierTagComponent } from "../tiertag/tiertag.component";
import { GeneSet } from "../../models/gene-set";
import { MessageService } from 'primeng/api';
import { BASKET_STORAGE_KEY, BasketService } from '../../services/basket.service';


describe('GeneSetListComponent', () => {
  let component: GeneSetListComponent;
  let fixture: ComponentFixture<GeneSetListComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GeneSetListComponent, CommonModule, TableModule, TagModule, Button, TierTagComponent],
      providers: [MessageService],
    }).compileComponents();

    fixture = TestBed.createComponent(GeneSetListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('expands a row to show its description, and collapses it again', async () => {
    // PrimeNG 18+ reads the expansion template only as "expandedrow"; under its old name
    // ("rowexpansion") the toggler did nothing.
    const geneset = { id: 430, name: 'EthanolWithdrawal', description: 'Genes changed in withdrawal' } as GeneSet;
    fixture.componentRef.setInput('geneSets', [geneset]);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const toggler = () => el.querySelector('tbody tr td:nth-last-child(2) button') as HTMLButtonElement;
    expect(el.textContent).not.toContain('Genes changed in withdrawal');

    toggler().click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(el.textContent).toContain('Genes changed in withdrawal');
    expect(el.querySelector('.pi-chevron-down')).not.toBeNull();

    toggler().click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(el.textContent).not.toContain('Genes changed in withdrawal');
  });

  it('adds a row to the basket, and takes it out again (G3-790)', () => {
    localStorage.removeItem(BASKET_STORAGE_KEY);
    const basket = TestBed.inject(BasketService);
    basket.clear();
    const geneset = { id: 430, name: 'EthanolWithdrawal', curation_id: 3, threshold: '0.05' } as GeneSet;
    fixture.componentRef.setInput('geneSets', [geneset]);
    fixture.detectChanges();
    const toggle = () => fixture.nativeElement.querySelector('tbody tr td:last-child button') as HTMLButtonElement;
    expect(toggle().getAttribute('aria-label')).toBe('Add GS430 to the basket');

    toggle().click();
    fixture.detectChanges();
    expect(basket.ids()).toEqual([430]);
    expect(basket.genesets()[0]).toEqual({ id: 430, name: 'EthanolWithdrawal', curation_id: 3, threshold: '0.05' });
    expect(toggle().getAttribute('aria-label')).toBe('Remove GS430 from the basket');

    toggle().click();
    fixture.detectChanges();
    expect(basket.ids()).toEqual([]);
  });

  it('shows plain headers where the rows are not sorted by the search', () => {
    fixture.componentRef.setInput('sortable', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('thead .sort-header').length).toBe(0);
    expect(fixture.nativeElement.querySelector('thead').textContent).toContain('Species');
  });
});
