// Types of the parser generated from makefile.pegjs. The generator copies this
// file next to the parser.

/** One of the shell's commands in a recipe line. */
export type MakefileCommand = {
  /** Its text without make's prefixes, and with `""` for what is quoted. */
  text: string;
  /** Whether `&` leaves it in the background. */
  background: boolean;
  redirects: boolean;
  /** Set when it only runs targets of the same Makefile. */
  make?: {
    targets: string[];
    /** How many it runs at once; `Infinity` for `-j` without a number. */
    jobs: number;
  };
};

export type MakefileRecipeLine = {
  type: "recipe";
  text: string;
  commands: MakefileCommand[];
};

/** Lines up to `endif` count only sometimes. */
export type MakefileConditional = { type: "if" | "endif" };

export type MakefileRule = {
  type: "rule";
  targets: {
    name: string;
    /** Whether a variable in it could make it any target's name. */
    anyName: boolean;
  }[];
  prerequisites: string[];
  /** Whether more than its prerequisites and recipe was given. */
  unclear: boolean;
  body: (MakefileRecipeLine | MakefileConditional)[];
};

/** An include or a call, which can add rules. */
export type MakefileHidden = { type: "hidden" };

/** The rules of a Makefile, in order, and the lines that change them. */
export declare function parse(
  input: string,
): (MakefileRule | MakefileConditional | MakefileHidden)[];
