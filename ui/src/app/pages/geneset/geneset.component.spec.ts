import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GeneSetComponent } from './geneset.component';
import { ActivatedRoute } from '@angular/router';
import { ApiBaseServiceFactory } from "jax-apiutils";
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { SessionService } from '../../services/session.service';
import { MessageService } from 'primeng/api';


describe('GeneSetComponent', () => {
  let component: GeneSetComponent;
  let fixture: ComponentFixture<GeneSetComponent>;
  const mockApiBaseServiceFactory = {
    create: jest.fn().mockReturnValue({
      getCollection: jest.fn().mockReturnValue(of({ data: [] }))
    })
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GeneSetComponent, NoopAnimationsModule],
      providers: [
        MessageService,
        { provide: ApiBaseServiceFactory, useValue: mockApiBaseServiceFactory },
        { provide: SessionService, useValue: { authenticated: false, refresh: jest.fn() } },
        {
          provide: ActivatedRoute,
          useValue: {
            params: of({ id: '123' }),
            snapshot: {
              paramMap: new Map<string, string>()
            }
          }
        }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(GeneSetComponent);
    component = fixture.componentInstance;
    
    component.geneset = {
      id: '123',
      genes: []
    };

    component.geneset_values = []
    
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('says why a gene set could not be shown, instead of loading forever (G3-790)', async () => {
    const api = {
      get: jest.fn().mockReturnValue(
        throwError(() => ({ status: 403, error: { detail: 'Not authorized to read gene set 123.' } })),
      ),
      getCollection: jest.fn().mockReturnValue(of({ data: [] })),
    };
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [GeneSetComponent, NoopAnimationsModule],
      providers: [
        MessageService,
        { provide: ApiBaseServiceFactory, useValue: { create: () => api } },
        { provide: SessionService, useValue: { authenticated: false, refresh: jest.fn() } },
        { provide: ActivatedRoute, useValue: { params: of({ id: '123' }), snapshot: { paramMap: new Map() } } },
      ],
    }).compileComponents();
    const page = TestBed.createComponent(GeneSetComponent);
    page.detectChanges();
    await page.whenStable();
    page.detectChanges();
    expect(page.componentInstance.loadError).toBe('Not authorized to read gene set 123.');
    const empty: HTMLElement = page.nativeElement.querySelector('app-empty-state');
    expect(empty.textContent).toContain('This gene set could not be shown');
    expect(page.nativeElement.querySelector('p-skeleton')).toBeNull();
  });

  it('does not keep showing the last gene set when the next one fails to load (review on PR #48)', async () => {
    const params = new BehaviorSubject<Record<string, string>>({ id: '1' });
    const api = {
      get: jest.fn((path: string) =>
        path === '/genesets/1'
          ? of({ object: { geneset: { id: 1, name: 'First', score_type: 3 }, geneset_values: [] } })
          : path === '/genesets/2'
            ? throwError(() => ({ status: 404, error: { detail: 'No gene set 2.' } }))
            : throwError(() => ({ status: 404 })),
      ),
      getCollection: jest.fn().mockReturnValue(of({ data: [] })),
    };
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [GeneSetComponent, NoopAnimationsModule],
      providers: [
        MessageService,
        { provide: ApiBaseServiceFactory, useValue: { create: () => api } },
        { provide: SessionService, useValue: { authenticated: false, refresh: jest.fn() } },
        { provide: ActivatedRoute, useValue: { params, snapshot: { paramMap: new Map() } } },
      ],
    }).compileComponents();
    const page = TestBed.createComponent(GeneSetComponent);
    page.detectChanges();
    await page.whenStable();
    expect(page.componentInstance.geneset?.name).toBe('First');

    params.next({ id: '2' });
    page.detectChanges();
    await page.whenStable();
    page.detectChanges();
    expect(page.componentInstance.geneset).toBeUndefined();
    expect(page.componentInstance.loadError).toBe('No gene set 2.');
    expect(page.nativeElement.textContent).not.toContain('First');
    expect(page.nativeElement.querySelector('app-empty-state')?.textContent).toContain('No gene set 2.');
  });
});
