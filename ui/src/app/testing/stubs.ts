import { BehaviorSubject } from 'rxjs';

import { Project } from '../services/projects.service';
import { SessionState } from '../services/session.service';

/** Test stand-ins shared by the specs (not part of the app). */

export function project(fields: Partial<Project> = {}): Project {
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

/** A SessionService stand-in driven by `state$`. */
export function sessionStub(state$: BehaviorSubject<SessionState | undefined>) {
  return {
    state$,
    get current() {
      return state$.value;
    },
    get authenticated() {
      return !!state$.value?.authenticated;
    },
    signInUrl: () => '/api/sessions/login',
  };
}
