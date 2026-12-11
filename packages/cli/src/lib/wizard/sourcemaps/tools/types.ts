/**
 * Options the source map upload tool setups take.
 */

export type SourceMapUploadToolConfigurationOptions = {
  selfHosted: boolean;
  url: string;
  authToken: string;
  orgSlug: string;
  projectSlug: string;
  /** Passed to the package manager when the tool setup installs packages. */
  forceInstall?: boolean | undefined;
};

export type SourceMapUploadToolConfigurationFunction = (
  options: SourceMapUploadToolConfigurationOptions,
) => Promise<void>;
