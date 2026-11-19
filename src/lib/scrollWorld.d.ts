export type ScrollWorldConfig = Record<string, unknown>;
export type ScrollWorldInstance = {
  dispose(): void;
  /** Settles once the opening poster has decoded (absent when there are no sections). */
  firstPainted?: Promise<void>;
  /** Flies to the end of the flight (the hand-off); false when there was nothing to fly. Absent when there are no sections. */
  flyToEnd?(): boolean;
  /**
   * Skips the flight: cuts to its end and plays the hand-off at once. Resolves
   * when the page below is in flow and scroll sits at its top; null while a
   * hand-off is already running. Absent when there are no sections.
   */
  skipToEnd?(): Promise<void> | null;
};
export function mountScrollWorld(container: HTMLElement, config: ScrollWorldConfig): ScrollWorldInstance;
