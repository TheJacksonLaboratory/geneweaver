import { ChangeDetectorRef, Component, inject, input, model, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { MultiSelectModule } from 'primeng/multiselect';
import { TagModule } from 'primeng/tag';
import { ToggleSwitchModule } from 'primeng/toggleswitch';

import { environment } from '../../environments/environment';
import { Group, GroupsService } from '../services/groups.service';
import { NotifyService } from '../services/notify.service';
import { describeHttpError, HttpFailure } from '../utils/http-error';
import { renderAfter } from '../utils/render-after';
import { RunShareResult, RunSharing, shareLinkUrl } from './tool-runs';

/** A group the run may be shared with, as the picker lists it. */
interface GroupOption {
  id: number;
  name: string;
}

/** The owner's groups, and any the run is shared with already (which may stay after they left). */
export function groupOptions(mine: Pick<Group, 'id' | 'name'>[], current: GroupOption[]): GroupOption[] {
  const options = new Map<number, GroupOption>();
  for (const group of [...mine, ...current]) {
    if (!options.has(group.id)) {
      options.set(group.id, { id: group.id, name: group.name ?? `Group ${group.id}` });
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The email addresses in what was typed: split on commas, spaces or new lines, lowercased. */
export function parseEmails(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((part) => part.trim().toLowerCase()).filter(Boolean))];
}

/**
 * Share one of the user's completed analyses (G3-845): with their groups, with people by email,
 * and by a link any signed-in user can open. Read-only for everyone it is shared with; they can
 * open, download and rerun it as their own.
 *
 * A link's address is shown once, when it is made: only its hash is kept. "New link" makes
 * another and stops the old one working for everyone who opened it.
 */
@Component({
  selector: 'app-share-run',
  imports: [
    ButtonModule,
    DialogModule,
    FormsModule,
    InputTextModule,
    MessageModule,
    MultiSelectModule,
    RouterLink,
    TagModule,
    ToggleSwitchModule,
  ],
  template: `
    <p-dialog
      [header]="'Share ' + title()"
      [(visible)]="visible"
      [modal]="true"
      [style]="{ width: '40rem', maxWidth: '95vw' }"
      (onShow)="load()"
      appendTo="body"
    >
      @if (errorMessage) {
        <p-message severity="error" [text]="errorMessage" styleClass="w-full mb-3 share-error" />
      }
      @if (loadFailed) {
        <p-button
          label="Try again"
          icon="pi pi-refresh"
          size="small"
          [outlined]="true"
          styleClass="mb-3 share-retry"
          (onClick)="load()"
        />
      }

      <label class="block font-semibold mb-1" for="shareRunGroups">Groups</label>
      <p-multiselect
        inputId="shareRunGroups"
        ariaLabel="Groups to share this analysis with"
        styleClass="w-full"
        [options]="choices"
        optionLabel="name"
        optionValue="id"
        [(ngModel)]="groupIds"
        [disabled]="!loaded"
        [loading]="loading"
        [filter]="choices.length > 8"
        display="chip"
        placeholder="No groups"
        appendTo="body"
      />
      @if (!loading && !choices.length) {
        <small class="block mt-1 text-color-secondary">
          You are in no groups yet. <a routerLink="/groups" (click)="visible.set(false)">Create or join one</a> to share with it.
        </small>
      }

      <label class="block font-semibold mt-3 mb-1" for="shareRunEmails">People</label>
      <input
        pInputText
        id="shareRunEmails"
        class="w-full share-emails"
        [(ngModel)]="emailText"
        [disabled]="!loaded"
        placeholder="Email addresses they signed up with, separated by commas"
      />

      <div class="flex align-items-center gap-2 mt-3">
        <p-toggleswitch inputId="shareRunLink" [(ngModel)]="link" [disabled]="!loaded" />
        <label for="shareRunLink">Anyone signed in who has the link can open it</label>
      </div>
      @if (linkUrl) {
        <div class="mt-2 p-2 surface-50 border-round share-link">
          <small class="block text-color-secondary mb-1">
            Copy the link now: it is shown only once. To share it again later, make a new one.
          </small>
          <div class="flex gap-2">
            <input pInputText class="flex-1 share-link-url" [value]="linkUrl" readonly aria-label="Share link" />
            <p-button icon="pi pi-copy" ariaLabel="Copy link" [outlined]="true" (onClick)="copyLink()" />
          </div>
        </div>
      } @else if (hasLink && link) {
        <small class="block mt-2 text-color-secondary">
          This analysis has a link. Its address was shown when it was made;
          <a href="" (click)="$event.preventDefault(); save(true)" class="new-link">make a new link</a>
          to see one again (the old one then stops working).
        </small>
      }

      @if (unreadable.length) {
        <p-message severity="warn" styleClass="w-full mt-3 share-unreadable">
          <div>
            {{ unreadable.length }} of the {{ recipients - unchecked }} people checked cannot read all of its gene sets,
            so they will not be able to open it, or will see it with those gene sets left out:
            <ul class="my-1 pl-3">
              @for (person of unreadable.slice(0, 10); track person.id) {
                <li>{{ person.name || 'User ' + person.id }}:
                  @for (id of person.geneset_ids; track id; let last = $last) {GS{{ id }}{{ last ? '' : ', ' }}}
                </li>
              }
            </ul>
            @if (unreadable.length > 10) {
              and {{ unreadable.length - 10 }} more.
            }
            Share those gene sets with them too, or leave it as it is.
          </div>
        </p-message>
      }

      @if (unchecked) {
        <p-message severity="info" styleClass="w-full mt-3 share-unchecked">
          <div>
            {{ unchecked }} of the {{ recipients }} people it is shared with were not checked: only the first
            {{ recipients - unchecked }} are. Any of them who cannot read all of its gene sets will not be
            able to open it, or will see it with those gene sets left out.
          </div>
        </p-message>
      }

      <small class="block mt-3 text-color-secondary">
        People you share with can open, download and rerun it as their own analysis. Only you can change
        or delete it. Each of them sees only the gene sets they are allowed to read.
      </small>

      <ng-template #footer>
        @if (shared) {
          <p-button
            label="Stop sharing"
            severity="danger"
            [text]="true"
            styleClass="stop-sharing"
            [disabled]="saving || !loaded"
            (onClick)="stopSharing()"
          />
        }
        <p-button label="Close" [text]="true" (onClick)="visible.set(false)" />
        <p-button
          label="Save"
          icon="pi pi-check"
          styleClass="save-run-sharing"
          [loading]="saving"
          [disabled]="!loaded"
          (onClick)="save()"
        />
      </ng-template>
    </p-dialog>
  `,
})
export class ShareRunComponent {
  private readonly changes = inject(ChangeDetectorRef);
  private readonly groups = inject(GroupsService);
  private readonly notify = inject(NotifyService);
  private readonly api: ApiBaseService = inject(ApiBaseServiceFactory).create(environment.urls.geneWeaverApi);

  readonly runId = input.required<number>();
  /** What the dialog's title calls the analysis, e.g. "UpSet run 12". */
  readonly title = input('this analysis');
  readonly visible = model(false);
  /** After a save: whether the run is now shared with anyone. */
  readonly sharedChange = output<boolean>();

  choices: GroupOption[] = [];
  groupIds: number[] = [];
  emailText = '';
  link = false;
  /** Whether the run has a link already, whose address cannot be shown again. */
  hasLink = false;
  /** A link made by the last save: shown once. */
  linkUrl?: string;
  shared = false;
  recipients = 0;
  /** Recipients past the API's limit on how many it checks. */
  unchecked = 0;
  unreadable: { id: number; name: string; geneset_ids: number[] }[] = [];
  loading = false;
  /**
   * Whether whom the run is shared with has been read, for this run. Until it has, nothing can
   * be saved: a save replaces the whole audience, so saving the empty form would unshare it.
   */
  loaded = false;
  loadFailed = false;
  saving = false;
  errorMessage?: string;

  /** Read whom the run is shared with, and the user's groups. Saving waits for this. */
  load(): void {
    const runId = this.runId();
    this.loading = true;
    this.loaded = false;
    this.loadFailed = false;
    this.errorMessage = undefined;
    this.linkUrl = undefined;
    this.unreadable = [];
    this.recipients = 0;
    this.unchecked = 0;
    // Nothing from the last run this dialog showed.
    this.apply({ run_id: runId, groups: [], users: [], link: false, shared_at: null });
    this.api
      .get<RunSharing>(`/tools/runs/${runId}/sharing`)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          // An answer for a run the dialog has moved on from.
          if (runId !== this.runId()) {
            return;
          }
          const sharing = response.object;
          if (!sharing) {
            this.failLoad();
            return;
          }
          this.apply(sharing);
          this.loaded = true;
          this.loadGroups(sharing.groups);
        },
        error: (error: HttpFailure) => {
          if (runId !== this.runId()) {
            return;
          }
          this.failLoad(error);
        },
      });
  }

  private failLoad(error?: HttpFailure): void {
    this.loading = false;
    this.loadFailed = true;
    this.errorMessage = error
      ? describeHttpError(error, 'see whom this analysis is shared with')
      : 'Could not see whom this analysis is shared with.';
  }

  private loadGroups(current: GroupOption[]): void {
    this.groups
      .list()
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (mine) => {
          this.choices = groupOptions(mine, current);
          this.loading = false;
        },
        error: () => {
          this.choices = groupOptions([], current);
          this.loading = false;
        },
      });
  }

  private apply(sharing: RunSharing): void {
    this.groupIds = sharing.groups.map((group) => group.id);
    this.emailText = sharing.users.map((user) => user.email).join(', ');
    this.link = sharing.link;
    this.hasLink = sharing.link;
    this.shared = sharing.groups.length > 0 || sharing.users.length > 0 || sharing.link;
  }

  /** Share with exactly what the form says; `replaceLink` makes a new link. */
  save(replaceLink = false): void {
    if (!this.loaded) {
      return;
    }
    this.send({
      group_ids: this.groupIds,
      user_emails: parseEmails(this.emailText),
      link: this.link || replaceLink,
      replace_link: replaceLink,
    });
  }

  stopSharing(): void {
    if (!this.loaded) {
      return;
    }
    this.send({ group_ids: [], user_emails: [], link: false, replace_link: false });
  }

  private send(body: { group_ids: number[]; user_emails: string[]; link: boolean; replace_link: boolean }): void {
    this.saving = true;
    this.errorMessage = undefined;
    this.api
      .put<RunShareResult>(`/tools/runs/${this.runId()}/sharing`, body)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          this.saving = false;
          const result = response.object;
          if (!result) {
            return;
          }
          this.apply(result);
          this.linkUrl = result.link_token ? shareLinkUrl(result.link_token) : undefined;
          this.recipients = result.recipients ?? 0;
          this.unchecked = result.unchecked ?? 0;
          this.unreadable = result.unreadable ?? [];
          this.notify.success(this.shared ? 'Sharing saved' : 'No longer shared');
          this.sharedChange.emit(this.shared);
        },
        error: (error: HttpFailure) => {
          this.saving = false;
          this.errorMessage = describeHttpError(error, 'share this analysis');
        },
      });
  }

  copyLink(): void {
    if (this.linkUrl && navigator.clipboard) {
      navigator.clipboard.writeText(this.linkUrl).then(
        () => this.notify.success('Link copied'),
        () => this.notify.error('The link was not copied', 'Select it and copy it yourself.'),
      );
    }
  }
}
