import { Component, input } from '@angular/core';

/**
 * What a page or panel shows when it has nothing to show (G3-790): an icon, a short line
 * saying so, what to do about it, and any actions projected inside.
 *
 * `role="status"` so it is announced when it replaces content, as after removing the last
 * gene set from the basket.
 */
@Component({
  selector: 'app-empty-state',
  template: `
    <div class="empty-state flex flex-column align-items-center text-center gap-2 py-5 px-3" role="status">
      <i [class]="'pi ' + icon() + ' text-3xl text-color-secondary'" aria-hidden="true"></i>
      <p class="m-0 font-semibold empty-state-title">{{ title() }}</p>
      @if (detail()) {
        <p class="m-0 text-color-secondary text-sm empty-state-detail">{{ detail() }}</p>
      }
      <ng-content />
    </div>
  `,
})
export class EmptyStateComponent {
  readonly icon = input('pi-inbox');
  readonly title = input.required<string>();
  readonly detail = input<string>();
}
