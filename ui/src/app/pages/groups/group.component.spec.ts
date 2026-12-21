import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { GroupDetail, GroupsService } from '../../services/groups.service';
import { SessionService, SessionState } from '../../services/session.service';
import { sessionStub } from '../../testing/stubs';
import { GroupComponent, memberLabel } from './group.component';

function detail(fields: Partial<GroupDetail> = {}): GroupDetail {
  return {
    id: 3,
    name: 'Lab',
    private: true,
    created: null,
    role: 'admin',
    member_count: 2,
    members: [
      { id: 10, email: 'me@x.org', name: 'Me', admin: true, is_you: true },
      { id: 20, email: 'ann@x.org', name: '', admin: false, is_you: false },
    ],
    ...fields,
  };
}

describe('GroupComponent (G3-797)', () => {
  let fixture: ComponentFixture<GroupComponent>;
  let component: GroupComponent;
  let groups: Record<string, jest.Mock>;
  let toasts: jest.SpyInstance;

  async function render(fields: Partial<GroupDetail> = {}): Promise<HTMLElement> {
    const state$ = new BehaviorSubject<SessionState | undefined>({ loginAvailable: true, authenticated: true });
    groups = {
      get: jest.fn().mockReturnValue(of(detail(fields))),
      update: jest.fn(),
      delete: jest.fn(),
      addMember: jest.fn(),
      setAdmin: jest.fn(),
      removeMember: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [GroupComponent],
      providers: [
        MessageService,
        provideRouter([]),
        { provide: GroupsService, useValue: groups },
        { provide: SessionService, useValue: sessionStub(state$) },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: '3' })) } },
      ],
    }).compileComponents();
    toasts = jest.spyOn(TestBed.inject(MessageService), 'add');
    fixture = TestBed.createComponent(GroupComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  /** The members on show; the group is loaded in every test that reads them. */
  const members = () => component.group?.members ?? [];

  it('names a member by name, else email', () => {
    expect(memberLabel({ name: ' ', email: 'a@b' })).toBe('a@b');
    expect(memberLabel({ name: 'Ann', email: 'a@b' })).toBe('Ann');
  });

  it('shows an admin the members, with Leave on their own row and Remove on others', async () => {
    const el = await render();
    const rows = el.querySelectorAll('tr.member-row');
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('.leave-group')).not.toBeNull();
    expect(rows[0].querySelector('.remove-member')).toBeNull();
    expect(rows[1].querySelector('.remove-member')).not.toBeNull();
    expect(rows[1].querySelector('.toggle-admin')).not.toBeNull();
    expect(el.querySelector('.add-member')).not.toBeNull();
    expect(el.querySelector('.delete-group')).not.toBeNull();
  });

  it('gives a plain member only Leave', async () => {
    const el = await render({
      role: 'member',
      members: [
        { id: 10, email: 'boss@x.org', name: 'Boss', admin: true, is_you: false },
        { id: 20, email: 'me@x.org', name: 'Me', admin: false, is_you: true },
      ],
    });
    expect(el.querySelector('.add-member')).toBeNull();
    expect(el.querySelector('.remove-member')).toBeNull();
    expect(el.querySelector('.toggle-admin')).toBeNull();
    expect(el.querySelector('.delete-group')).toBeNull();
    expect(el.querySelector('.leave-group')).not.toBeNull();
  });

  it('adds a member by email', async () => {
    await render();
    groups.addMember.mockReturnValue(of(detail()));
    component.newMemberEmail = ' new@x.org ';
    component.newMemberAdmin = true;
    component.addMember();
    expect(groups.addMember).toHaveBeenCalledWith(3, 'new@x.org', true);
    expect(component.newMemberEmail).toBe('');
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Added new@x.org as an admin' }));
  });

  it('says why a member could not be added', async () => {
    await render();
    groups.addMember.mockReturnValue(
      throwError(() => ({ status: 404, error: { detail: 'No GeneWeaver user has the email x@y.org.' } })),
    );
    component.newMemberEmail = 'x@y.org';
    component.addMember();
    expect(component.newMemberEmail).toBe('x@y.org');
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', detail: 'No GeneWeaver user has the email x@y.org.' }),
    );
  });

  it('makes a member an admin', async () => {
    await render();
    groups.setAdmin.mockReturnValue(of(detail()));
    component.setAdmin(members()[1], true);
    expect(groups.setAdmin).toHaveBeenCalledWith(3, 20, true);
    expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ summary: 'ann@x.org is now an admin' }));
  });

  it('asks before removing a member, then reloads the group', async () => {
    await render();
    groups.removeMember.mockReturnValue(of(undefined));
    const ann = members()[1];
    component.remove(ann);
    expect(groups.removeMember).not.toHaveBeenCalled();
    component.remove(ann);
    expect(groups.removeMember).toHaveBeenCalledWith(3, 20);
    expect(groups.get).toHaveBeenCalledTimes(2);
  });

  it('leaves the group and goes back to the groups', async () => {
    await render();
    groups.removeMember.mockReturnValue(of(undefined));
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const me = members()[0];
    component.remove(me);
    component.remove(me);
    expect(groups.removeMember).toHaveBeenCalledWith(3, 10);
    expect(navigate).toHaveBeenCalledWith(['/groups']);
  });

  it('says why the last admin could not leave', async () => {
    await render();
    groups.removeMember.mockReturnValue(
      throwError(() => ({ status: 409, error: { detail: "This is the group's only admin: make someone else an admin, or delete the group." } })),
    );
    const me = members()[0];
    component.remove(me);
    component.remove(me);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'You did not leave the group', detail: expect.stringContaining('only admin') }),
    );
  });

  it('renames the group and makes it public', async () => {
    await render();
    groups.update.mockReturnValue(of(detail({ name: 'Core', private: false })));
    component.startEditing();
    component.editName = 'Core';
    component.editPrivate = false;
    component.saveEdit();
    expect(groups.update).toHaveBeenCalledWith(3, { name: 'Core', private: false });
    expect(component.group?.name).toBe('Core');
  });

  it('asks before deleting the group', async () => {
    await render();
    groups.delete.mockReturnValue(of(undefined));
    const navigate = jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component.deleteGroup();
    expect(groups.delete).not.toHaveBeenCalled();
    component.deleteGroup();
    expect(groups.delete).toHaveBeenCalledWith(3);
    expect(navigate).toHaveBeenCalledWith(['/groups']);
  });
});
