import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { CheckboxModule } from 'primeng/checkbox';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { Subscription } from 'rxjs';

import { EmptyStateComponent } from '../../components/empty-state/empty-state.component';
import { GroupDetail, GroupMember, GroupsService } from '../../services/groups.service';
import { NotifyService } from '../../services/notify.service';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';
import { memberCount } from './groups.component';

/** How a member is named: their name, else their email. */
export function memberLabel(member: Pick<GroupMember, 'name' | 'email'>): string {
  return member.name?.trim() || member.email;
}

/**
 * One group (G3-797): its members, and for its admins renaming it, making it private or
 * public, adding members by email, promoting and demoting them, removing them, and
 * deleting the group. Any member may leave.
 *
 * The API keeps every rule -- a group always keeps an admin -- and says why when it refuses.
 */
@Component({
  selector: 'app-group',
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
  templateUrl: './group.component.html',
})
export class GroupComponent implements OnInit, OnDestroy {
  readonly session = inject(SessionService);
  private readonly groups = inject(GroupsService);
  private readonly notify = inject(NotifyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly changes = inject(ChangeDetectorRef);

  readonly memberCount = memberCount;
  readonly memberLabel = memberLabel;

  groupId?: number;
  group?: GroupDetail;
  loading = false;
  errorMessage?: string;
  busy = false;

  editing = false;
  editName = '';
  editPrivate = true;

  newMemberEmail = '';
  newMemberAdmin = false;

  /** The member whose removal (or the user's own leaving) awaits a second click. */
  confirmingRemove?: number;
  confirmingDelete = false;

  private subscriptions: Subscription[] = [];

  ngOnInit(): void {
    this.subscriptions.push(
      this.route.paramMap.pipe(renderAfter(this.changes)).subscribe((params) => {
        const id = Number(params.get('id'));
        this.groupId = Number.isInteger(id) && id > 0 ? id : undefined;
        this.group = undefined;
        this.errorMessage = undefined;
        this.editing = false;
        this.confirmingRemove = undefined;
        this.confirmingDelete = false;
        if (this.groupId === undefined) {
          this.errorMessage = 'There is no such group.';
        } else if (this.session.authenticated) {
          this.load();
        }
      }),
      this.session.state$.pipe(renderAfter(this.changes)).subscribe((state) => {
        if (state?.authenticated && this.groupId !== undefined && !this.group && !this.loading && !this.errorMessage) {
          this.load();
        }
      }),
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
  }

  get isAdmin(): boolean {
    return this.group?.role === 'admin';
  }

  /** The caller's own member row, if they are in the group (a GeneWeaver admin may not be). */
  get you(): GroupMember | undefined {
    return this.group?.members.find((member) => member.is_you);
  }

  load(): void {
    const groupId = this.groupId;
    if (groupId === undefined) {
      return;
    }
    this.loading = true;
    this.errorMessage = undefined;
    this.groups
      .get(groupId)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (group) => {
          if (groupId !== this.groupId) {
            return;
          }
          this.loading = false;
          this.group = group;
        },
        error: (error: HttpFailure) => {
          if (groupId !== this.groupId) {
            return;
          }
          this.loading = false;
          this.errorMessage = describeHttpError(error, 'open this group');
        },
      });
  }

  /** Run a change that answers with the group, show the new group, and say what happened. */
  private change(
    request: ReturnType<GroupsService['get']>,
    done: (group: GroupDetail) => string,
    failed: string,
    action: string,
  ): void {
    this.busy = true;
    request.pipe(renderAfter(this.changes)).subscribe({
      next: (group) => {
        this.busy = false;
        this.group = group;
        this.notify.success(done(group));
      },
      error: (error: HttpFailure) => {
        this.busy = false;
        this.notify.error(failed, error, action);
      },
    });
  }

  startEditing(): void {
    if (!this.group) {
      return;
    }
    this.editName = this.group.name;
    this.editPrivate = this.group.private;
    this.editing = true;
  }

  get canSaveEdit(): boolean {
    return !this.busy && !!this.editName.trim();
  }

  saveEdit(): void {
    const group = this.group;
    if (!group || !this.canSaveEdit) {
      return;
    }
    const changes: { name?: string; private?: boolean } = {};
    if (this.editName.trim() !== group.name) {
      changes.name = this.editName.trim();
    }
    if (this.editPrivate !== group.private) {
      changes.private = this.editPrivate;
    }
    this.editing = false;
    if (!Object.keys(changes).length) {
      return;
    }
    this.change(this.groups.update(group.id, changes), () => 'Group saved', 'The group was not saved', 'save the group');
  }

  get canAddMember(): boolean {
    return !this.busy && this.newMemberEmail.trim().includes('@');
  }

  addMember(): void {
    const group = this.group;
    if (!group || !this.canAddMember) {
      return;
    }
    const email = this.newMemberEmail.trim();
    const admin = this.newMemberAdmin;
    this.change(
      this.groups.addMember(group.id, email, admin),
      () => {
        this.newMemberEmail = '';
        this.newMemberAdmin = false;
        return `Added ${email}${admin ? ' as an admin' : ''}`;
      },
      `${email} was not added`,
      'add the member',
    );
  }

  setAdmin(member: GroupMember, admin: boolean): void {
    const group = this.group;
    if (!group || this.busy) {
      return;
    }
    this.change(
      this.groups.setAdmin(group.id, member.id, admin),
      () => `${memberLabel(member)} is ${admin ? 'now an admin' : 'no longer an admin'}`,
      `${memberLabel(member)} was not ${admin ? 'made an admin' : 'changed'}`,
      'change their role',
    );
  }

  /** Remove a member, or leave (the user's own row); each takes a second click. */
  remove(member: GroupMember): void {
    const group = this.group;
    if (!group || this.busy) {
      return;
    }
    if (this.confirmingRemove !== member.id) {
      this.confirmingRemove = member.id;
      return;
    }
    this.confirmingRemove = undefined;
    this.busy = true;
    this.groups
      .removeMember(group.id, member.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: () => {
          this.busy = false;
          if (member.is_you) {
            this.notify.success(`You left "${group.name}"`);
            this.router.navigate(['/groups']);
            return;
          }
          this.notify.success(`Removed ${memberLabel(member)} from "${group.name}"`);
          this.load();
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error(
            member.is_you ? 'You did not leave the group' : `${memberLabel(member)} was not removed`,
            error,
            member.is_you ? 'leave the group' : 'remove the member',
          );
        },
      });
  }

  deleteGroup(): void {
    const group = this.group;
    if (!group || this.busy) {
      return;
    }
    if (!this.confirmingDelete) {
      this.confirmingDelete = true;
      return;
    }
    this.busy = true;
    this.groups
      .delete(group.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: () => {
          this.busy = false;
          this.notify.success(`Deleted group "${group.name}"`, 'Projects shared with it are no longer shared with it.');
          this.router.navigate(['/groups']);
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.confirmingDelete = false;
          this.notify.error('The group was not deleted', error, 'delete the group');
        },
      });
  }
}
