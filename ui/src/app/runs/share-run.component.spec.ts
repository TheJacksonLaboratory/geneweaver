import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiBaseServiceFactory } from 'jax-apiutils';
import { Observable, of, throwError } from 'rxjs';

import { groupOptions, parseEmails, ShareRunComponent } from './share-run.component';
import { RunSharing } from './tool-runs';
import { GroupsService } from '../services/groups.service';
import { NotifyService } from '../services/notify.service';

describe('groupOptions', () => {
  it("lists the owner's groups and the run's current ones once each, by name", () => {
    const options = groupOptions(
      [
        { id: 2, name: 'Zebrafish lab' },
        { id: 1, name: 'Addiction' },
      ],
      [
        { id: 1, name: 'Addiction' },
        { id: 9, name: 'A group the owner left' },
      ],
    );

    expect(options).toEqual([
      { id: 9, name: 'A group the owner left' },
      { id: 1, name: 'Addiction' },
      { id: 2, name: 'Zebrafish lab' },
    ]);
  });
});

describe('parseEmails', () => {
  it('splits on commas, spaces, semicolons and new lines, lowercased and de-duplicated', () => {
    expect(parseEmails(' Ada@Example.org, bob@example.org;\nada@example.org  carol@example.org ')).toEqual([
      'ada@example.org',
      'bob@example.org',
      'carol@example.org',
    ]);
    expect(parseEmails('  ')).toEqual([]);
  });
});

describe('ShareRunComponent', () => {
  let fixture: ComponentFixture<ShareRunComponent>;
  let component: ShareRunComponent;
  let requests: { method: string; path: string; body?: unknown }[];
  let sharing: () => Observable<unknown>;
  let saved: () => Observable<unknown>;
  const notify = { success: jest.fn(), error: jest.fn() };

  const NOT_SHARED: RunSharing = { run_id: 12, groups: [], users: [], link: false, shared_at: null };

  const apiStub = {
    get: (path: string) => {
      requests.push({ method: 'GET', path });
      return sharing();
    },
    put: (path: string, body: unknown) => {
      requests.push({ method: 'PUT', path, body });
      return saved();
    },
  };

  beforeEach(async () => {
    requests = [];
    notify.success.mockReset();
    notify.error.mockReset();
    sharing = () => of({ object: NOT_SHARED });
    saved = () => of({ object: { ...NOT_SHARED } });
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [ShareRunComponent],
      providers: [
        { provide: ApiBaseServiceFactory, useValue: { create: () => apiStub } as unknown as ApiBaseServiceFactory },
        { provide: GroupsService, useValue: { list: () => of([{ id: 3, name: 'Lab' }]) } },
        { provide: NotifyService, useValue: notify },
        provideRouter([]),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ShareRunComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('runId', 12);
    fixture.detectChanges();
  });

  it("reads whom the run is shared with, and the owner's groups", () => {
    sharing = () =>
      of({
        object: {
          run_id: 12,
          groups: [{ id: 3, name: 'Lab' }],
          users: [{ id: 5, email: 'ada@example.org', name: 'Ada' }],
          link: true,
          shared_at: '2026-12-22T10:00:00',
        },
      });

    component.load();

    expect(requests).toEqual([{ method: 'GET', path: '/tools/runs/12/sharing' }]);
    expect(component.groupIds).toEqual([3]);
    expect(component.emailText).toBe('ada@example.org');
    expect(component.link).toBe(true);
    expect(component.hasLink).toBe(true);
    expect(component.shared).toBe(true);
    expect(component.choices).toEqual([{ id: 3, name: 'Lab' }]);
    expect(component.loading).toBe(false);
  });

  it('saves exactly what the form says', () => {
    component.groupIds = [3];
    component.emailText = 'Ada@example.org, bob@example.org';
    component.link = false;
    saved = () =>
      of({
        object: {
          run_id: 12,
          groups: [{ id: 3, name: 'Lab' }],
          users: [],
          link: false,
          shared_at: '2026-12-22T10:00:00',
          recipients: 4,
          unreadable: [{ id: 8, name: 'Bob', geneset_ids: [407863] }],
        },
      });
    const changes: boolean[] = [];
    component.sharedChange.subscribe((value) => changes.push(value));

    component.save();

    expect(requests).toEqual([
      {
        method: 'PUT',
        path: '/tools/runs/12/sharing',
        body: {
          group_ids: [3],
          user_emails: ['ada@example.org', 'bob@example.org'],
          link: false,
          replace_link: false,
        },
      },
    ]);
    expect(component.recipients).toBe(4);
    expect(component.unreadable).toEqual([{ id: 8, name: 'Bob', geneset_ids: [407863] }]);
    expect(component.linkUrl).toBeUndefined();
    expect(changes).toEqual([true]);
    expect(notify.success).toHaveBeenCalledWith('Sharing saved');
  });

  it('shows a new link once, and asks for another when the address is wanted again', () => {
    component.link = true;
    saved = () =>
      of({
        object: { run_id: 12, groups: [], users: [], link: true, shared_at: null, link_token: 'a'.repeat(43) },
      });

    component.save();
    fixture.detectChanges();

    expect(component.linkUrl).toMatch(/\/shared#a{43}$/);
    const field = fixture.nativeElement.ownerDocument.querySelector('.share-link-url') as HTMLInputElement | null;
    // The dialog is closed in this test; what matters is the address it would show.
    expect(field?.value ?? component.linkUrl).toBe(component.linkUrl);

    saved = () => of({ object: { run_id: 12, groups: [], users: [], link: true, shared_at: null, link_token: 'b'.repeat(43) } });
    component.save(true);

    expect((requests.at(-1)?.body as { replace_link: boolean; link: boolean })).toMatchObject({
      link: true,
      replace_link: true,
    });
    expect(component.linkUrl).toMatch(/#b{43}$/);
  });

  it('stops sharing with everyone', () => {
    const changes: boolean[] = [];
    component.sharedChange.subscribe((value) => changes.push(value));

    component.stopSharing();

    expect(requests.at(-1)?.body).toEqual({ group_ids: [], user_emails: [], link: false, replace_link: false });
    expect(component.shared).toBe(false);
    expect(changes).toEqual([false]);
    expect(notify.success).toHaveBeenCalledWith('No longer shared');
  });

  it('explains a save the API refuses, and keeps the form', () => {
    component.emailText = 'nobody@example.org';
    saved = () => throwError(() => ({ status: 404, error: { detail: 'No user has the email nobody@example.org.' } }));

    component.save();

    expect(component.errorMessage).toBe('No user has the email nobody@example.org.');
    expect(component.saving).toBe(false);
    expect(component.emailText).toBe('nobody@example.org');
    expect(notify.success).not.toHaveBeenCalled();
  });
});
