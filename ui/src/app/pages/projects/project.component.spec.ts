import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { BasketService } from '../../services/basket.service';
import { GroupsService } from '../../services/groups.service';
import { ProjectsService } from '../../services/projects.service';
import { SessionService, SessionState } from '../../services/session.service';
import { project, sessionStub } from '../../testing/stubs';
import { ProjectComponent, shareOptions } from './project.component';

describe('ProjectComponent (G3-797)', () => {
  let fixture: ComponentFixture<ProjectComponent>;
  let component: ProjectComponent;
  let state$: BehaviorSubject<SessionState | undefined>;
  let projects: Record<string, jest.Mock>;
  let groups: { list: jest.Mock };
  let toasts: jest.SpyInstance;

  async function render(fields = {}, signedIn = true): Promise<HTMLElement> {
    localStorage.clear();
    state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: signedIn });
    projects = {
      get: jest.fn().mockReturnValue(of(project({ groups: [{ id: 4, name: 'Lab' }], ...fields }))),
      genesets: jest.fn().mockReturnValue(
        of({ project_id: 7, genesets: [{ id: 1, name: 'A', species_id: 1, count: 10 }, { id: 2, name: 'B' }], withheld: 1 }),
      ),
      update: jest.fn(),
      delete: jest.fn(),
      removeGenesets: jest.fn(),
      addGenesets: jest.fn(),
      share: jest.fn(),
    };
    groups = { list: jest.fn().mockReturnValue(of([{ id: 5, name: 'Core' }])) };
    await TestBed.configureTestingModule({
      imports: [ProjectComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: ProjectsService, useValue: projects },
        { provide: GroupsService, useValue: groups },
        { provide: SessionService, useValue: sessionStub(state$) },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: '7' })) } },
      ],
    }).compileComponents();
    TestBed.inject(BasketService).clear();
    toasts = jest.spyOn(TestBed.inject(MessageService), 'add');
    fixture = TestBed.createComponent(ProjectComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('offers the owner\'s groups and those the project is shared with already', () => {
    expect(shareOptions([{ id: 5, name: 'core' }, { id: 4, name: 'Lab' }], [{ id: 9, name: 'Alpha' }, { id: 4, name: 'Lab' }])).toEqual([
      { id: 9, name: 'Alpha' },
      { id: 5, name: 'core' },
      { id: 4, name: 'Lab' },
    ]);
  });

  it('shows the project, its gene sets, and how many are withheld', async () => {
    const el = await render();
    expect(projects.get).toHaveBeenCalledWith(7);
    expect(el.querySelector('.project-name')?.textContent).toContain('Dopamine');
    expect(el.querySelectorAll('tr.geneset-row').length).toBe(2);
    expect(el.querySelector('.withheld-note')?.textContent).toContain('1 gene set more is in this project');
    expect(el.querySelector('.sharing-panel')?.textContent).toContain('Lab');
  });

  it('gives someone it is shared with no owner controls', async () => {
    const el = await render({ is_owner: false, owner_name: 'Ann' });
    expect(el.querySelector('.edit-project')).toBeNull();
    expect(el.querySelector('.delete-project')).toBeNull();
    expect(el.querySelector('.start-sharing')).toBeNull();
    expect(el.textContent).toContain('Shared by Ann');
  });

  it('opens Analyze on the project', async () => {
    const el = await render();
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    (el.querySelector('button.analyze-project') as HTMLButtonElement).click();
    expect(String(navigate.mock.calls[0][0])).toBe('/analyze?project=7');
  });

  it('renames the project and changes its notes', async () => {
    await render();
    projects.update.mockReturnValue(of(project({ name: 'Renamed', notes: 'n' })));
    component.startEditing();
    component.editName = ' Renamed ';
    component.editNotes = 'n';
    component.saveEdit();
    expect(projects.update).toHaveBeenCalledWith(7, { name: 'Renamed', notes: 'n' });
    expect(component.project?.name).toBe('Renamed');
    expect(component.editing).toBe(false);
  });

  it('sends nothing when the edit changed nothing', async () => {
    await render();
    component.startEditing();
    component.saveEdit();
    expect(projects.update).not.toHaveBeenCalled();
  });

  it('shares the project with exactly the picked groups', async () => {
    await render();
    projects.share.mockReturnValue(of(project({ groups: [{ id: 5, name: 'Core' }] })));
    component.startSharing();
    expect(component.shareGroupIds).toEqual([4]);
    expect(component.shareChoices.map((group) => group.id)).toEqual([5, 4]);
    component.shareGroupIds = [5];
    component.saveSharing();
    expect(projects.share).toHaveBeenCalledWith(7, [5]);
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Shared with Core' }));
  });

  it('takes the ticked gene sets out', async () => {
    await render();
    projects.removeGenesets.mockReturnValue(of({ project_id: 7, removed: [1] }));
    component.selected = [component.genesets[0]];
    component.removeSelected();
    expect(projects.removeGenesets).toHaveBeenCalledWith(7, [1]);
    expect(component.genesets.map((geneset) => geneset.id)).toEqual([2]);
    expect(component.project?.geneset_count).toBe(1);
  });

  it('adds the basket and reloads the gene sets', async () => {
    await render();
    TestBed.inject(BasketService).add([{ id: 2, name: 'B' }, { id: 3, name: 'C' }]);
    projects.addGenesets.mockReturnValue(of({ project_id: 7, added: [3], already_in_project: [2] }));
    component.addBasket();
    expect(projects.addGenesets).toHaveBeenCalledWith(7, [2, 3]);
    expect(projects.genesets).toHaveBeenCalledTimes(2);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Added 1 gene set to "Dopamine"', detail: '1 gene set was in it already.' }),
    );
  });

  it('puts every listed gene set in the basket', async () => {
    await render();
    component.addAllToBasket();
    expect(TestBed.inject(BasketService).ids()).toEqual([1, 2]);
  });

  it('asks before deleting, then goes back to the projects', async () => {
    await render();
    projects.delete.mockReturnValue(of(undefined));
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component.deleteProject();
    expect(projects.delete).not.toHaveBeenCalled();
    component.deleteProject();
    expect(projects.delete).toHaveBeenCalledWith(7);
    expect(navigate).toHaveBeenCalledWith(['/projects']);
  });

  it('says why a project could not be opened', async () => {
    localStorage.clear();
    const el = await render();
    projects.get.mockReturnValue(throwError(() => ({ status: 403, error: { detail: 'Project 7 is not shared with you.' } })));
    component.project = undefined;
    component.load();
    fixture.detectChanges();
    expect(el.querySelector('app-empty-state')?.textContent).toContain('Project 7 is not shared with you.');
  });

  it('waits for sign-in before loading', async () => {
    await render({}, false);
    expect(projects.get).not.toHaveBeenCalled();
    state$.next({ loginAvailable: true, authenticated: true });
    expect(projects.get).toHaveBeenCalledWith(7);
  });
});
