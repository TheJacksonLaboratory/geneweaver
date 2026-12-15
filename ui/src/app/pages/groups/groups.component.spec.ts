import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { Group, GroupsService } from '../../services/groups.service';
import { SessionService, SessionState } from '../../services/session.service';
import { sessionStub } from '../../testing/stubs';
import { GroupsComponent, memberCount } from './groups.component';

function group(fields: Partial<Group> = {}): Group {
  return { id: 3, name: 'Lab', private: true, created: null, role: 'admin', member_count: 2, ...fields };
}

describe('GroupsComponent (G3-797)', () => {
  let fixture: ComponentFixture<GroupsComponent>;
  let state$: BehaviorSubject<SessionState | undefined>;
  let groups: Record<string, jest.Mock>;

  async function render(signedIn = true): Promise<HTMLElement> {
    state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: signedIn });
    groups = {
      list: jest.fn().mockReturnValue(of([group(), group({ id: 4, name: 'Core', role: 'member' })])),
      listPublic: jest.fn().mockReturnValue(of([group({ id: 8, name: 'Open', private: false, role: null })])),
      create: jest.fn(),
      join: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [GroupsComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: GroupsService, useValue: groups },
        { provide: SessionService, useValue: sessionStub(state$) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(GroupsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('counts members in words', () => {
    expect(memberCount(1)).toBe('1 member');
    expect(memberCount(null)).toBe('0 members');
  });

  it('lists the user\'s groups with their role, and public groups to join', async () => {
    const el = await render();
    expect(el.querySelectorAll('.my-groups tr.group-row').length).toBe(2);
    expect(el.querySelector('.my-groups')?.textContent).toContain('Admin');
    expect(el.querySelector('.my-groups')?.textContent).toContain('Member');
    expect(el.querySelectorAll('.public-groups tr.public-group-row').length).toBe(1);
  });

  it('asks a signed-out user to sign in', async () => {
    const el = await render(false);
    expect(el.querySelector('.sign-in-note')?.textContent).toContain('Sign in to see your groups');
    expect(groups.list).not.toHaveBeenCalled();
  });

  it('creates a group and opens it to add members', async () => {
    await render();
    groups.create.mockReturnValue(of({ ...group({ id: 11, name: 'New' }), members: [] }));
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const component = fixture.componentInstance;
    component.newGroupName = 'New';
    component.newGroupPrivate = false;
    component.create();
    expect(groups.create).toHaveBeenCalledWith('New', false);
    expect(navigate).toHaveBeenCalledWith(['/groups', 11]);
  });

  it('joins a public group and lists it as the user\'s', async () => {
    await render();
    const open = group({ id: 8, name: 'Open', private: false, role: 'member' });
    groups.join.mockReturnValue(of({ ...open, members: [] }));
    const component = fixture.componentInstance;
    component.join(component.publicGroups[0]);
    expect(groups.join).toHaveBeenCalledWith(8);
    expect(component.publicGroups).toEqual([]);
    expect(component.mine.map((g) => g.name)).toEqual(['Core', 'Lab', 'Open']);
  });

  it('says when the groups could not be listed', async () => {
    await render();
    groups.list.mockReturnValue(throwError(() => ({ status: 500 })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.groups-error')?.textContent).toContain('GeneWeaver could not list your groups');
  });
});
