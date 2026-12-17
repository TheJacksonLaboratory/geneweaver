import { TestBed } from '@angular/core/testing';
import { ApiBaseServiceFactory } from 'jax-apiutils';
import { of } from 'rxjs';

import { GroupsService } from './groups.service';
import { ProjectsService } from './projects.service';

/** The calls the services make, answered with `{object: answer}`. */
function fakeApi(answer: unknown = {}) {
  const reply = () => of({ object: answer });
  return {
    get: jest.fn(reply),
    post: jest.fn(reply),
    put: jest.fn(reply),
    patch: jest.fn(reply),
    delete: jest.fn(reply),
  };
}

describe('GroupsService and ProjectsService routes (G3-797)', () => {
  let api: ReturnType<typeof fakeApi>;

  beforeEach(() => {
    api = fakeApi();
    TestBed.configureTestingModule({
      providers: [{ provide: ApiBaseServiceFactory, useValue: { create: () => api } }],
    });
  });

  it('calls the groups routes the API serves', () => {
    const groups = TestBed.inject(GroupsService);
    groups.list().subscribe();
    groups.listPublic().subscribe();
    groups.get(3).subscribe();
    groups.create('Lab', false).subscribe();
    groups.update(3, { name: 'Core' }).subscribe();
    groups.delete(3).subscribe();
    groups.join(3).subscribe();
    groups.addMember(3, 'a@b.org', true).subscribe();
    groups.setAdmin(3, 9, false).subscribe();
    groups.removeMember(3, 9).subscribe();
    expect(api.get.mock.calls.map((call) => call[0])).toEqual(['/groups', '/groups/public', '/groups/3']);
    expect(api.post.mock.calls).toEqual([
      ['/groups', { name: 'Lab', private: false }],
      ['/groups/3/join', {}],
      ['/groups/3/members', { email: 'a@b.org', admin: true }],
    ]);
    expect(api.patch.mock.calls).toEqual([
      ['/groups/3', { name: 'Core' }],
      ['/groups/3/members/9', { admin: false }],
    ]);
    expect(api.delete.mock.calls.map((call) => call[0])).toEqual(['/groups/3', '/groups/3/members/9']);
  });

  it('calls the gene-set sharing routes', () => {
    const groups = TestBed.inject(GroupsService);
    groups.genesetSharing(500).subscribe();
    groups.shareGeneset(500, [7, 8]).subscribe();
    groups.unshareGeneset(500, 7).subscribe();
    expect(api.get).toHaveBeenCalledWith('/genesets/500/groups');
    expect(api.post).toHaveBeenCalledWith('/genesets/500/groups', { group_ids: [7, 8] });
    expect(api.delete).toHaveBeenCalledWith('/genesets/500/groups/7');
  });

  it('calls the project routes for changing, sharing and emptying a project', () => {
    const projects = TestBed.inject(ProjectsService);
    projects.get(5).subscribe();
    projects.update(5, { starred: true }).subscribe();
    projects.delete(5).subscribe();
    projects.removeGenesets(5, [1, 2]).subscribe();
    projects.share(5, []).subscribe();
    expect(api.get).toHaveBeenCalledWith('/projects/5');
    expect(api.patch).toHaveBeenCalledWith('/projects/5', { starred: true });
    expect(api.delete.mock.calls.map((call) => call[0])).toEqual([
      '/projects/5',
      '/projects/5/genesets?geneset_ids=1&geneset_ids=2',
    ]);
    expect(api.put).toHaveBeenCalledWith('/projects/5/groups', { group_ids: [] });
  });

  it('answers an empty list when the API gives none', (done) => {
    api.get.mockReturnValue(of({ object: undefined }));
    TestBed.inject(GroupsService)
      .list()
      .subscribe((groups) => {
        expect(groups).toEqual([]);
        done();
      });
  });
});
