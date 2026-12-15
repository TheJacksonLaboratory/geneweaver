import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { ProjectsService } from '../../services/projects.service';
import { SessionService, SessionState } from '../../services/session.service';
import { project, sessionStub } from '../../testing/stubs';
import { projectOrder, ProjectsComponent } from './projects.component';

describe('ProjectsComponent (G3-797)', () => {
  let fixture: ComponentFixture<ProjectsComponent>;
  let state$: BehaviorSubject<SessionState | undefined>;
  let projects: { list: jest.Mock; create: jest.Mock; update: jest.Mock };
  let toasts: jest.SpyInstance;

  async function render(signedIn = true): Promise<HTMLElement> {
    state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: signedIn });
    projects = {
      list: jest.fn().mockReturnValue(
        of({
          own: [project({ id: 1, name: 'Beta', starred: true }), project({ id: 2, name: 'alpha', groups: [{ id: 4, name: 'Lab' }] })],
          shared: [project({ id: 3, name: 'Theirs', is_owner: false, owner_name: 'Ann' })],
        }),
      ),
      create: jest.fn(),
      update: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [ProjectsComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: ProjectsService, useValue: projects },
        { provide: SessionService, useValue: sessionStub(state$) },
      ],
    }).compileComponents();
    toasts = jest.spyOn(TestBed.inject(MessageService), 'add');
    fixture = TestBed.createComponent(ProjectsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('orders starred projects first, then by name', () => {
    const sorted = [project({ id: 1, name: 'b' }), project({ id: 2, name: 'A' }), project({ id: 3, name: 'z', starred: true })].sort(
      projectOrder,
    );
    expect(sorted.map((p) => p.id)).toEqual([3, 2, 1]);
  });

  it('lists the user\'s projects and those shared with them', async () => {
    const el = await render();
    expect(el.querySelectorAll('.own-projects tr.project-row').length).toBe(2);
    expect(el.querySelectorAll('.shared-projects tr.project-row').length).toBe(1);
    expect(el.querySelector('.own-projects')?.textContent).toContain('Lab');
    expect(el.querySelector('.own-projects')?.textContent).toContain('Only you');
    expect(el.querySelector('.shared-projects')?.textContent).toContain('Ann');
  });

  it('asks a signed-out user to sign in, and lists nothing', async () => {
    const el = await render(false);
    expect(el.querySelector('.sign-in-note')?.textContent).toContain('Sign in to see your projects');
    expect(projects.list).not.toHaveBeenCalled();
  });

  it('creates an empty project, in order', async () => {
    await render();
    projects.create.mockReturnValue(of(project({ id: 9, name: 'Gamma', geneset_count: 0 })));
    const component = fixture.componentInstance;
    component.newProjectName = ' Gamma ';
    component.create();
    expect(projects.create).toHaveBeenCalledWith('Gamma', []);
    expect(component.own.map((p) => p.id)).toEqual([1, 2, 9]);
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Created project "Gamma"' }));
  });

  it('stars a project and moves it up', async () => {
    await render();
    projects.update.mockReturnValue(of(project({ id: 2, name: 'alpha', starred: true })));
    const component = fixture.componentInstance;
    component.toggleStar(component.own[1]);
    expect(projects.update).toHaveBeenCalledWith(2, { starred: true });
    expect(component.own.map((p) => p.id)).toEqual([2, 1]);
  });

  it('says when the projects could not be listed', async () => {
    await render();
    projects.list.mockReturnValue(throwError(() => ({ status: 500 })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.projects-error')?.textContent).toContain(
      'GeneWeaver could not list your projects (HTTP 500).',
    );
  });
});
