import { Component, computed, inject, input } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';

import { BasketGeneSet, BasketService } from '../../services/basket.service';
import { NotifyService } from '../../services/notify.service';

/**
 * Add a gene set to the basket, or take it out (G3-790). One control, used wherever a gene
 * set is shown -- a search result row, the gene set page -- so the basket is reached the
 * same way everywhere.
 *
 * `compact` is an icon button for a table row; otherwise it is labelled.
 */
@Component({
  selector: 'app-basket-toggle',
  imports: [ButtonModule, TooltipModule],
  template: `
    <p-button
      [icon]="inBasket() ? 'pi pi-check' : 'pi pi-plus'"
      [label]="compact() ? '' : inBasket() ? 'In basket' : 'Add to basket'"
      [outlined]="!inBasket()"
      [rounded]="compact()"
      [text]="compact() && !inBasket()"
      size="small"
      styleClass="basket-toggle"
      [pTooltip]="compact() ? tooltip() : undefined"
      tooltipPosition="left"
      [ariaLabel]="tooltip()"
      (onClick)="toggle()"
    />
  `,
})
export class BasketToggleComponent {
  private readonly basket = inject(BasketService);
  private readonly notify = inject(NotifyService);

  readonly geneset = input.required<BasketGeneSet>();
  readonly compact = input(false);

  readonly inBasket = computed(() => this.basket.ids().includes(this.geneset().id));
  readonly tooltip = computed(() =>
    this.inBasket()
      ? `Remove GS${this.geneset().id} from the basket`
      : `Add GS${this.geneset().id} to the basket`,
  );

  toggle(): void {
    const geneset = this.geneset();
    if (this.inBasket()) {
      this.basket.remove(geneset.id);
      return;
    }
    if (!this.basket.add(geneset).added) {
      this.notify.error('The basket is full', `It holds at most ${this.basket.count()} gene sets.`);
    }
  }
}
