import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { forkJoin, Subscription } from 'rxjs';

import { EmptyStateComponent } from '../../components/empty-state/empty-state.component';
import { Group, GroupsService } from '../../services/groups.service';
import { NotifyService } from '../../services/notify.service';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';

/** "3 members", "1 member". */
export function memberCount(count: number | null | undefined): string {
  const n = count ?? 0;
  return `${n.toLocaleString()} member${n === 1 ? '' : 's'}`;
}

/**
 * The user's groups and the public groups they may join (G3-797): legacy's Manage Groups,
 * on the same rows (G3-796). A group opens on its own page for its members and settings.
 */
@Component({
  selector: 'app-groups',
  imports: [
    ButtonModule,
    CardModule,
    CheckboxModule,
    EmptyStateComponent,
    FormsModule,
    InputTextModule,
    MessageModule,
    RouterLink,
    TableModule,
    TagModule,
  ],
  templateUrl: './groups.component.html',
})
export class GroupsComponent implements OnInit, OnDestroy {
  readonly session = inject(SessionService);
  private readonly groups = inject(GroupsService);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly changes = inject(ChangeDetectorRef);

  readonly memberCount = memberCount;

  mine: Group[] = [];
  publicGroups: Group[] = [];
  loading = false;
  loaded = false;
  errorMessage?: string;

  newGroupName = '';
  newGroupPrivate = true;
  creating = false;
  /** Public groups being joined. */
  readonly joining = new Set<number>();

  private sessionChanges?: Subscription;

  ngOnInit(): void {
    this.sessionChanges = this.session.state$.pipe(renderAfter(this.changes)).subscribe((state) => {
      if (state?.authenticated && !this.loaded && !this.loading) {
        this.load();
      }
    });
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
  }

  load(): void {
    this.loading = true;
    this.errorMessage = undefined;
    forkJoin({ mine: this.groups.list(), publicGroups: this.groups.listPublic() })
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: ({ mine, publicGroups }) => {
          this.mine = mine;
          this.publicGroups = publicGroups;
          this.loading = false;
          this.loaded = true;
        },
        error: (error: HttpFailure) => {
          this.loading = false;
          this.errorMessage = describeHttpError(error, 'list your groups');
        },
      });
  }

  get canCreate(): boolean {
    return !this.creating && !!this.newGroupName.trim();
  }

  /** A new group with the user as its admin; it opens on its page to add members. */
  create(): void {
    if (!this.canCreate) {
      return;
    }
    this.creating = true;
    this.groups
      .create(this.newGroupName.trim(), this.newGroupPrivate)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (group) => {
          this.creating = false;
          this.newGroupName = '';
          this.notify.success(`Created group "${group.name}"`, 'Add its members here.');
          this.router.navigate(['/groups', group.id]);
        },
        error: (error: HttpFailure) => {
          this.creating = false;
          this.notify.error('The group was not created', error, 'create the group');
        },
      });
  }

  join(group: Group): void {
    if (this.joining.has(group.id)) {
      return;
    }
    this.joining.add(group.id);
    this.groups
      .join(group.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (joined) => {
          this.joining.delete(group.id);
          this.publicGroups = this.publicGroups.filter((candidate) => candidate.id !== group.id);
          this.mine = [...this.mine, joined].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
          this.notify.success(`Joined "${joined.name}"`);
        },
        error: (error: HttpFailure) => {
          this.joining.delete(group.id);
          this.notify.error(`You did not join "${group.name}"`, error, 'join the group');
        },
      });
  }
}
