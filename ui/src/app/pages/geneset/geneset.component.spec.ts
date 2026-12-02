import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GeneSetComponent } from './geneset.component';
import { ActivatedRoute } from '@angular/router';
import { ApiBaseServiceFactory } from "jax-apiutils";
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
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
});
