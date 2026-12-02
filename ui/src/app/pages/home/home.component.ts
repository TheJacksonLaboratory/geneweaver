import { Component, inject, viewChild, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
// The previous search bar, kept for reference; replaced by GenesetSearchComponent (G3-777, G3-764).
// import { SearchBarComponent } from "../../components/searchbar/searchbar.component";
import { GenesetSearchComponent } from "../../components/genesetsearch/geneset-search.component";
import { ButtonModule } from "primeng/button";
import { PaginatorModule, PaginatorState } from "primeng/paginator";
import { GeneSetListComponent } from "../../components/genesetlist/genesetlist.component";
import { Paging } from "jax-apiutils"
import { GeneSet } from "../../models/gene-set";
import { Router } from "@angular/router";
import { EmptyStateComponent } from "../../components/empty-state/empty-state.component";
import { BasketService } from "../../services/basket.service";
import { NotifyService } from "../../services/notify.service";

@Component({
  selector: 'app-home',
  imports: [CommonModule, GenesetSearchComponent, GeneSetListComponent, ButtonModule, PaginatorModule, EmptyStateComponent],
  templateUrl: './home.component.html',
  styleUrl: './home.component.scss',
})
export class HomeComponent {
  private router = inject(Router);
  readonly basket = inject(BasketService);
  private readonly notify = inject(NotifyService);

  isSearchActive = false;
  isLoading = false;
  geneSets: GeneSet[] = [];
  searchValue = '';
  paging: Paging | null = null;
  readonly isSpinning = signal(true);

  // @ViewChild(SearchBarComponent) searchBarComponent!: SearchBarComponent;
  readonly searchField = viewChild.required(GenesetSearchComponent);

  constructor() {
    setTimeout(() => this.isSpinning.set(false), 700);
  }

  /** Results on this page not yet in the basket. */
  get notInBasket(): GeneSet[] {
    return this.geneSets.filter((geneset) => !this.basket.has(geneset.id));
  }

  /** Put every result on this page in the basket (G3-790). */
  addPageToBasket(): void {
    const { added, refused } = this.basket.add(this.notInBasket);
    if (refused) {
      this.notify.error(
        'The basket is full',
        `${added} added; ${refused} did not fit. Remove some from the basket first.`,
      );
    } else {
      this.notify.success(`Added ${added} gene set${added === 1 ? '' : 's'} to the basket`);
    }
  }

  onSearchExecuted() {
    this.isSearchActive = true;
    this.isLoading = true;
  }

  onSearchCompleted(geneSets: GeneSet[]) {
    this.geneSets = geneSets;
    this.isLoading = false;
  }

  onSearchPaging(paging: Paging | undefined) {
    this.paging = paging ?? null;
  }

  /** Another page from the paginator: fetch it, and bring the top of the results into view. */
  onPageChange(page: PaginatorState) {
    this.searchField().changePage(page);
    document.getElementById('genesetResults')?.scrollIntoView?.({ block: 'start' });
  }

  onLogoClick() {
    this.router.navigate(['/']);
    this.isSearchActive = false;
    this.searchValue = '';
    this.geneSets = [];
    this.paging = null;
    // this.searchBarComponent.clearSearch();
    this.searchField().clear();
    this.isSpinning.set(true);
    setTimeout(() => this.isSpinning.set(false), 700);
  }
}
