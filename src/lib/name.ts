/**
 * The tool's name, in one place: its command, its state folder (`~/.local/state/<name>/`), its plugin folders
 * (`.agents/<name>/plugins/`), the envelope its messages arrive in (`<<name> ...>`), its environment variables
 * (`<NAME>_STATE_DIR`, ...), its skill and the file name of its omp extension.
 */
export const NAME = 'omw';

/** The product's name, as people read it (ohmywired.com). */
export const PRODUCT = 'ohmywired';

/** Its environment variables' prefix: `OMW` for `OMW_STATE_DIR`. */
export const ENV_PREFIX = NAME.toUpperCase().replace(/[^A-Z0-9]/g, '_');

/** The tag a message arrives in: `<omw mark="..." ...>`. */
export const ENVELOPE_TAG = NAME;

/** One of its environment variables: `envVar('STATE_DIR')` is `OMW_STATE_DIR`. */
export function envVar(key: string): string {
  return `${ENV_PREFIX}_${key}`;
}
