import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HomeComponent } from './home.component';
// The previous search bar, replaced by GenesetSearchComponent (G3-777, G3-764).
// import { SearchBarComponent } from "../../components/searchbar/searchbar.component";
import { GenesetSearchComponent } from "../../components/genesetsearch/geneset-search.component";
import { GeneSetListComponent } from "../../components/genesetlist/genesetlist.component";
import { GeneSet } from "../../models/gene-set";
import { By } from '@angular/platform-browser';
import { MockService } from "ng-mocks";
import { ApiBaseServiceFactory } from "jax-apiutils";
import { ActivatedRoute } from "@angular/router";
import { of } from "rxjs";
import { BasketService } from "../../services/basket.service";
import { MessageService } from 'primeng/api';

describe('HomeComponent', () => {
  let component: HomeComponent;
  let fixture: ComponentFixture<HomeComponent>;
  const mockApiBaseServiceFactory = MockService(ApiBaseServiceFactory);
  const mockGeneset = {
    "id": 36435,
    "user_id": 623,
    "file_id": 70425,
    "curation_id": 2,
    "species_id": 1,
    "name": "Hippocampus Gene expression correlates of Open Field -Total distance in the perimeter in Females & Males BXD",
    "abbreviation": "HPC OF_TOT_PERIM_DIST_PCT F&M BXD M430v2 RMA",
    "publication_id": 104,
    "description": "Hippocampus Gene Expression Correlates for OF_TOT_PERIM_DIST_PCT measured in BXD RI Females & Males obtained using GeneNetwork Hippocampus Consortium M430v2 (Jun06) RMA. The OF_TOT_PERIM_DIST_PCT measures Open Field -Total distance in the perimeter under the domain Basal Behavior. The correlates were thresholded at a p-value of less than 0.001.",
    "count": 36,
    "score_type": 1,
    "threshold": "0.001",
    "status": "normal",
    "gene_id_type": 71,
    "attribution": '',
    "created": "2010-03-23",
    "updated": "2024-10-22T14:59:57.497457",
    publication_abstract: '',
    publication_authors: '',
    publication_journal: '',
    publication_month: '',
    publication_pages: '',
    publication_pubmed_id: '',
    publication_title: '',
    publication_volume: '',
    publication_year: ''
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        HomeComponent,
        // SearchBarComponent,
        GenesetSearchComponent,
        GeneSetListComponent,
      ],
      providers: [
        MessageService,
        {provide: ApiBaseServiceFactory, useValue: mockApiBaseServiceFactory},
        {
          provide: ActivatedRoute,
          useValue: {
            queryParams: of({search: ''})
          }
        }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(HomeComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('Initial State', () => {
    it('should initialize with default values', () => {
      expect(component.isSearchActive).toBeFalsy();
      expect(component.isLoading).toBeFalsy();
      expect(component.geneSets).toEqual([]);
      expect(component.searchValue).toBe('');
      expect(component.paging).toBeNull();
    });

    it('should display the GeneWeaver logo', () => {
      const logoElement = fixture.debugElement.query(By.css('img[src="geneweaver-logo.png"]'));
      expect(logoElement).toBeTruthy();
      expect(logoElement.nativeElement.className).toContain('spin-animation');
    });

    it('should display the GeneWeaver title', () => {
      const titleElement = fixture.debugElement.query(By.css('#title'));
      expect(titleElement).toBeTruthy();
      expect(titleElement.nativeElement.textContent.trim()).toBe('GeneWeaver');
    });
  });

  describe('Search Functionality', () => {
    it('should handle search execution', () => {
      component.onSearchExecuted();
      expect(component.isSearchActive).toBeTruthy();
      expect(component.isLoading).toBeTruthy();
    });

    it('should handle search completion', () => {
      const mockGeneSets: GeneSet[] = [
        mockGeneset
      ];

      component.onSearchCompleted(mockGeneSets);
      expect(component.geneSets).toEqual(mockGeneSets);
      expect(component.isLoading).toBeFalsy();
    });
  });

  describe('UI State Changes', () => {
    it('should adjust margin-top based on search state', () => {
      // Test initial state
      const initialContainer = fixture.debugElement.query(By.css('#home'));
      expect(initialContainer.styles['marginTop']).toBe('18vh');

      // Test after search activation
      component.isSearchActive = true;
      fixture.detectChanges();
      expect(initialContainer.styles['marginTop']).toBe('0px');
    });

    it('should show gene set list only when results exist', () => {
      // Initial state - no results
      let geneSetList = fixture.debugElement.query(By.css('#genesetResults'));
      expect(geneSetList).toBeNull();

      // After adding results
      component.geneSets = [
        mockGeneset
      ];
      fixture.detectChanges();
      geneSetList = fixture.debugElement.query(By.css('#genesetResults'));
      expect(geneSetList).toBeTruthy();
    });
  });

  describe('Result counts', () => {
    it('shows the total found above the table and a paginator below it', () => {
      component.searchField().totalRecords = 1696;
      component.geneSets = [mockGeneset];
      fixture.detectChanges();
      const total = fixture.debugElement.query(By.css('#resultsTotal'));
      expect(total.nativeElement.textContent.replace(/\s+/g, ' ').trim()).toBe('1,696 gene sets found');
      expect(fixture.debugElement.query(By.css('#resultsPaginator'))).toBeTruthy();
    });

    it('fetches the page the paginator asks for', () => {
      const changePage = jest.spyOn(component.searchField(), 'changePage').mockImplementation(() => undefined);
      component.onPageChange({ first: 25, rows: 25 });
      expect(changePage).toHaveBeenCalledWith({ first: 25, rows: 25 });
    });
  });

  describe('Basket (G3-790)', () => {
    it("adds this page's results to the basket, all at once", () => {
      const basket = TestBed.inject(BasketService);
      basket.clear();
      component.geneSets = [mockGeneset, { ...mockGeneset, id: mockGeneset.id + 1 }];
      fixture.detectChanges();
      const button = fixture.debugElement.query(By.css('#addPageToBasket button')).nativeElement as HTMLButtonElement;
      expect(button.textContent).toContain('Add page to basket (2)');
      button.click();
      fixture.detectChanges();
      expect(basket.ids()).toEqual([mockGeneset.id, mockGeneset.id + 1]);
      expect(button.disabled).toBe(true);
      expect(button.textContent).toContain('All on this page in basket');
      basket.clear();
    });
  });

  describe('Style Classes', () => {
    it('should apply correct font family to title', () => {
      const titleElement = fixture.debugElement.query(By.css('.carrois-gothic-regular'));
      expect(titleElement).toBeTruthy();
    });

    it('should apply spin animation to logo', () => {
      const logoElement = fixture.debugElement.query(By.css('.spin-animation'));
      expect(logoElement).toBeTruthy();
    });
  });

  describe('Child Component Integration', () => {
    // it('should include SearchBarComponent', () => {
    //   const searchBar = fixture.debugElement.query(By.directive(SearchBarComponent));
    //   expect(searchBar).toBeTruthy();
    // });

    it('should include the autocomplete GenesetSearchComponent', () => {
      const searchField = fixture.debugElement.query(By.directive(GenesetSearchComponent));
      expect(searchField).toBeTruthy();
    });

    it('should include GeneSetListComponent when results exist', () => {
      component.geneSets = [
        mockGeneset
      ];
      fixture.detectChanges();

      const geneSetList = fixture.debugElement.query(By.directive(GeneSetListComponent));
      expect(geneSetList).toBeTruthy();
    });
  });

  describe('Responsive Layout', () => {
    it('should have responsive width classes', () => {
      const responsiveContainer = fixture.debugElement.query(By.css('.w-full.md\\:w-12.lg\\:w-10.xl\\:w-8.xxl\\:w-6.sm\\:w-full'));
      expect(responsiveContainer).toBeTruthy();
    });
  });
});