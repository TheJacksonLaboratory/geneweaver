import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { BasketService } from '../../services/basket.service';
import { Project, ProjectsService } from '../../services/projects.service';
import { SessionService, SessionState } from '../../services/session.service';
import { BasketComponent, genesetCount } from './basket.component';

function project(fields: Partial<Project> = {}): Project {
  return {
    id: 7,
    name: 'Dopamine',
    notes: '',
    starred: false,
    owner_id: 1,
    owner_name: 'Me',
    is_owner: true,
    public: false,
    geneset_count: 2,
    groups: [],
    ...fields,
  };
}

describe('BasketComponent (G3-790, G3-796)', () => {
  let fixture: ComponentFixture<BasketComponent>;
  let basket: BasketService;
  let state$: BehaviorSubject<SessionState | undefined>;
  let projects: { listOwn: jest.Mock; create: jest.Mock; addGenesets: jest.Mock };
  let toasts: jest.SpyInstance;

  async function render(signedIn = true): Promise<HTMLElement> {
    localStorage.clear();
    state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: signedIn });
    projects = {
      listOwn: jest.fn().mockReturnValue(of([project()])),
      create: jest.fn(),
      addGenesets: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [BasketComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: ProjectsService, useValue: projects },
        {
          provide: SessionService,
          useValue: {
            state$,
            get current() {
              return state$.value;
            },
            get authenticated() {
              return !!state$.value?.authenticated;
            },
            signInUrl: () => '/api/sessions/login',
          },
        },
      ],
    }).compileComponents();
    basket = TestBed.inject(BasketService);
    basket.clear();
    toasts = jest.spyOn(TestBed.inject(MessageService), 'add');
    fixture = TestBed.createComponent(BasketComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  const refresh = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  it('counts gene sets in words', () => {
    expect(genesetCount(1)).toBe('1 gene set');
    expect(genesetCount(1200)).toBe('1,200 gene sets');
  });

  it('says the basket is empty, and where gene sets come from', async () => {
    const el = await render();
    expect(el.querySelector('app-empty-state')?.textContent).toContain('Your basket is empty');
    expect(el.querySelector('app-gene-set-list')).toBeNull();
  });

  it('lists the basket and links Analyze to it', async () => {
    const el = await render();
    basket.add([
      { id: 1, name: 'A' },
      { id: 2, name: 'B' },
    ]);
    await refresh();
    expect(el.querySelector('.basket-count')?.textContent).toContain('2 gene sets');
    expect(el.querySelectorAll('app-gene-set-list tbody tr').length).toBe(2);
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    (el.querySelector('button.analyze-basket') as HTMLButtonElement).click();
    expect(String(navigate.mock.calls[0][0])).toBe('/analyze?from=basket');
  });

  it('asks before emptying the basket', async () => {
    await render();
    basket.add({ id: 1, name: 'A' });
    const component = fixture.componentInstance;
    component.clear();
    expect(basket.count()).toBe(1);
    expect(component.confirmingClear).toBe(true);
    component.clear();
    expect(basket.count()).toBe(0);
  });

  it('saves the basket as a new project', async () => {
    await render();
    basket.add([
      { id: 1, name: 'A' },
      { id: 2, name: 'B' },
    ]);
    projects.create.mockReturnValue(of(project({ id: 9, name: 'Mine', geneset_count: 2 })));
    const component = fixture.componentInstance;
    component.newProjectName = '  Mine ';
    component.saveAsProject();
    expect(projects.create).toHaveBeenCalledWith('Mine', [1, 2]);
    expect(component.ownProjects.map((p) => p.id)).toEqual([9, 7]);
    expect(component.newProjectName).toBe('');
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'success', summary: 'Saved project "Mine"', detail: '2 gene sets in it.' }),
    );
  });

  it('says why a save failed, in a toast', async () => {
    await render();
    basket.add({ id: 1, name: 'A' });
    projects.create.mockReturnValue(
      throwError(() => ({ status: 403, error: { detail: 'You cannot read gene set(s) GS1.' } })),
    );
    const component = fixture.componentInstance;
    component.newProjectName = 'Mine';
    component.saveAsProject();
    expect(component.saving).toBe(false);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        summary: 'The project was not saved',
        detail: 'You cannot read gene set(s) GS1.',
      }),
    );
  });

  it('adds the basket to one of the user\'s projects, saying what was there already', async () => {
    await render();
    basket.add([
      { id: 1, name: 'A' },
      { id: 2, name: 'B' },
    ]);
    projects.addGenesets.mockReturnValue(of({ project_id: 7, added: [1], already_in_project: [2] }));
    const component = fixture.componentInstance;
    component.targetProjectId = 7;
    component.addToProject();
    expect(projects.addGenesets).toHaveBeenCalledWith(7, [1, 2]);
    expect(component.ownProjects[0].geneset_count).toBe(3);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: 'Added 1 gene set to "Dopamine"',
        detail: '1 gene set was in it already.',
      }),
    );
  });

  it('asks a signed-out user to sign in to save, and lists no projects', async () => {
    const el = await render(false);
    basket.add({ id: 1, name: 'A' });
    await refresh();
    expect(el.querySelector('.sign-in-to-save')?.textContent).toContain('Sign in to save the basket');
    expect(projects.listOwn).not.toHaveBeenCalled();
  });

  it('lists projects once the user signs in', async () => {
    await render(false);
    state$.next({ loginAvailable: true, authenticated: true });
    expect(projects.listOwn).toHaveBeenCalledTimes(1);
    state$.next({ loginAvailable: true, authenticated: true });
    expect(projects.listOwn).toHaveBeenCalledTimes(1);
  });

  it('says when projects could not be listed', async () => {
    localStorage.clear();
    const el = await render();
    projects.listOwn.mockReturnValue(throwError(() => ({ status: 500 })));
    fixture.componentInstance.loadProjects();
    basket.add({ id: 1, name: 'A' });
    await refresh();
    expect(el.querySelector('.projects-error')?.textContent).toContain(
      'GeneWeaver could not list your projects (HTTP 500).',
    );
  });
});
