import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of } from 'rxjs';

import { GenesetSharing, GroupsService } from '../../../services/groups.service';
import { ProjectsService } from '../../../services/projects.service';
import { SessionService, SessionState } from '../../../services/session.service';
import { project, sessionStub } from '../../../testing/stubs';
import { GenesetSharingComponent } from './geneset-sharing.component';

describe('GenesetSharingComponent (G3-797)', () => {
  let fixture: ComponentFixture<GenesetSharingComponent>;
  let component: GenesetSharingComponent;
  let state$: BehaviorSubject<SessionState | undefined>;
  let projects: Record<string, jest.Mock>;
  let groups: Record<string, jest.Mock>;
  let toasts: jest.SpyInstance;

  async function render(sharing: Partial<GenesetSharing> = {}, signedIn = true): Promise<HTMLElement> {
    state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: signedIn });
    projects = {
      listOwn: jest.fn().mockReturnValue(of([project()])),
      addGenesets: jest.fn(),
    };
    groups = {
      genesetSharing: jest.fn().mockReturnValue(
        of({ geneset_id: 500, public: false, groups: [{ id: 7, name: 'Lab' }], can_share: true, ...sharing }),
      ),
      list: jest.fn().mockReturnValue(of([{ id: 7, name: 'Lab' }, { id: 8, name: 'Core' }])),
      shareGeneset: jest.fn(),
      unshareGeneset: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [GenesetSharingComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: ProjectsService, useValue: projects },
        { provide: GroupsService, useValue: groups },
        { provide: SessionService, useValue: sessionStub(state$) },
      ],
    }).compileComponents();
    toasts = jest.spyOn(TestBed.inject(MessageService), 'add');
    fixture = TestBed.createComponent(GenesetSharingComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('genesetId', 500);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('shows nothing to a signed-out user, and asks the API nothing', async () => {
    const el = await render({}, false);
    expect(el.querySelector('.geneset-sharing')).toBeNull();
    expect(groups.genesetSharing).not.toHaveBeenCalled();
  });

  it('lets the owner share with their other groups', async () => {
    const el = await render();
    expect(el.querySelector('.shared-group')?.textContent).toContain('Lab');
    expect(component.groupsToShareWith.map((group) => group.id)).toEqual([8]);
    groups.shareGeneset.mockReturnValue(
      of({ geneset_id: 500, public: false, groups: [{ id: 7, name: 'Lab' }, { id: 8, name: 'Core' }], can_share: true }),
    );
    component.shareGroupIds = [8];
    component.share();
    expect(groups.shareGeneset).toHaveBeenCalledWith(500, [8]);
    expect(component.groupsToShareWith).toEqual([]);
  });

  it('stops sharing with a group', async () => {
    await render();
    groups.unshareGeneset.mockReturnValue(of({ geneset_id: 500, public: false, groups: [], can_share: true }));
    component.unshare({ id: 7, name: 'Lab' });
    expect(groups.unshareGeneset).toHaveBeenCalledWith(500, 7);
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'GS500 is no longer shared with Lab' }));
  });

  it('offers a reader no sharing controls, and lists no groups', async () => {
    const el = await render({ can_share: false });
    expect(el.querySelector('.share-geneset')).toBeNull();
    expect(groups.list).not.toHaveBeenCalled();
  });

  it('says a public gene set is shared with everyone', async () => {
    const el = await render({ public: true, groups: [] });
    expect(el.querySelector('.shared-public')?.textContent).toContain('Everyone');
    expect(el.querySelector('.share-geneset')).toBeNull();
  });

  it('adds the gene set to a project, or says it is there already', async () => {
    await render();
    projects.addGenesets.mockReturnValue(of({ project_id: 7, added: [500], already_in_project: [] }));
    component.targetProjectId = 7;
    component.addToProject();
    expect(projects.addGenesets).toHaveBeenCalledWith(7, [500]);
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Added GS500 to "Dopamine"' }));
    projects.addGenesets.mockReturnValue(of({ project_id: 7, added: [], already_in_project: [500] }));
    component.addToProject();
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'GS500 is in "Dopamine" already' }));
  });
});
