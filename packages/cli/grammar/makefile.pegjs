// Grammar for the parts of a Makefile that say what its targets run:
//
//   api web: install | build ; echo hi     a rule, with its recipe below it
//   ifdef CI ... endif                     what makes a rule conditional
//   include x.mk, $(eval ...)              what can add rules we can't see
//
// It reads every file: a line it doesn't know is skipped, and a rule it can
// read only in part is marked `unclear`. Nothing is expanded, so a word keeps
// its `$(VAR)` as written.
makefile
  = lines:line* { return lines.filter(Boolean); }

line
  = _ comment? newline { return null; }
  / define { return null; }
  / conditional
  / include
  / assignment eol { return null; }
  / rule
  / call
  / skip { return null; }

skip = char+ newline?

// --- Rules -----------------------------------------------------------------

rule
  = [ ]* targets:targets _ colon needs:needs body:bodyLine* {
      return {
        type: "rule",
        targets,
        prerequisites: needs.prerequisites,
        unclear: needs.unclear,
        body: [...needs.inline, ...body.filter(Boolean)],
      };
    }

targets = head:target tail:(__ @target)* { return [head, ...tail]; }

// `$(APPS)` can be any target and `app-$(X)` too, but `$(BIN)/tool` is a file.
target
  = parts:(reference / $(escape / [^\\$:#=|;& \t\r\n])+)+ {
      const [variables, literals] = [true, false].map((variable) => parts.filter((part) => part.startsWith("$") === variable));
      return { name: parts.join(""), anyName: variables.length > 0 && !literals.join("").includes("/") };
    }

colon = ("&:" / "::" / ":") ![:=]

needs
  // `dev: PORT = 3000` sets a variable for the target and what it needs.
  = _ assignment eol { return { prerequisites: [], unclear: true, inline: [] }; }
  / _ prerequisites:words _ inline:inlineRecipe? _ comment? eol {
      return { prerequisites, unclear: false, inline: inline ? [inline] : [] };
    }
  // A static pattern rule, `$(OBJS): %.o: %.c`, or something else.
  / char* eol { return { prerequisites: [], unclear: true, inline: [] }; }

// The `|` before order-only prerequisites is no name.
words
  = words:(@word (__ / &[|;#\r\n] / !.) / "|" _ { return null; })* { return words.filter(Boolean); }

word = $(reference / escape / [^\\$:#=|; \t\r\n])+

inlineRecipe = ";" @recipe

bodyLine
  = "\t" @recipe eol
  / _ comment? newline { return null; }
  / conditional

// --- Recipes ---------------------------------------------------------------

// One line of a recipe, split into the shell's commands.
recipe
  = [@+\- \t]* before:(command operator)* last:command shellComment? {
      const commands = before.map(([command, operator]) => ({ ...command, background: operator === "&" }));
      return { type: "recipe", text: text(), commands: [...commands, last].filter((command) => command.text) };
    }

operator = "&&" / "||" / "|&" / ";;" / [;|&]

command
  = _ make:makeCall _ &(operator / shellComment / eol) {
      return { text: text().trim(), background: false, redirects: false, make };
    }
  / parts:(quoted / redirect / reference / escape / continuation { return " "; } / $[^\\"'$;|&<>\r\n \t]+ / @$[ \t]+ !"#" / ["'$\\])* {
      return {
        text: parts.map((part) => part.redirect ?? part).join("").trim(),
        background: false,
        redirects: parts.some((part) => part.redirect),
      };
    }

// Only its length matters, so what is quoted can't look like a command.
quoted
  = ("\"" (escape / continuation / [^"\\\r\n])* "\"" / "'" (continuation / [^'\r\n])* "'") { return '""'; }

redirect = redirect:$(("&>" / ">&" / "<&" / [<>]) [<>&]*) { return { redirect }; }

shellComment = [ \t]* "#" char*

// A call that only runs targets of the same Makefile.
makeCall
  = ("$(MAKE)" / "${MAKE}" / "make" &[ \t\\]) args:(__ @makeArgument)+ &{ return args.some((arg) => arg.target); } {
      const jobs = args.find((arg) => arg.jobs);
      return { targets: args.flatMap((arg) => arg.target ?? []), jobs: jobs ? jobs.jobs : 1 };
    }

makeArgument
  = ("-s" / "--no-print-directory") argumentEnd { return {}; }
  // `-j` takes its number with or without a space, and has no limit without.
  / ("-j" / "--jobs") jobs:([ =]? @$[0-9]+)? argumentEnd { return { jobs: jobs ? Number(jobs) : Infinity }; }
  / target:$([A-Za-z0-9_] [A-Za-z0-9_.-]*) argumentEnd { return { target }; }

argumentEnd = &([ \t\\;|&] / eol)


// --- Lines that change rules -----------------------------------------------

conditional
  = [ ]* type:("ifeq" / "ifneq" / "ifdef" / "ifndef") ![A-Za-z0-9_] char* eol { return { type: "if" }; }
  / [ ]* "endif" ![A-Za-z0-9_] char* eol { return { type: "endif" }; }
  / [ ]* "else" ![A-Za-z0-9_] char* eol { return null; }

// A `.env` file only sets variables.
include
  = _ [-s]? "include" __ ".env" [^ \t\r\n]* _ comment? eol { return null; }
  / _ [-s]? "include" __ char* eol { return { type: "hidden" }; }

// A call on a line of its own, such as `$(eval ...)`. These only print.
call
  = _ "$" [({] ("info" / "warning" / "error") __ char* eol { return null; }
  / _ reference char* eol { return { type: "hidden" }; }

define
  = _ (modifier __)* "define" __ char* newline defineLine* _ "endef" ![A-Za-z0-9_] char* eol

defineLine = define / !(_ "endef" ![A-Za-z0-9_]) char* newline

assignment
  = (modifier __)* (reference / [^\\$:#=+?! \t\r\n])+ _ (":::=" / "::=" / ":=" / "?=" / "+=" / "!=" / "=") char*

modifier = "export" / "override" / "private" / "unexport"

// --- Text ------------------------------------------------------------------

reference = $("$" (parentheses / braces / [^\r\n]))
parentheses = "(" (reference / parentheses / continuation / [^()\r\n])* ")"
braces = "{" (reference / braces / continuation / [^{}\r\n])* "}"

escape = "\\" [^\r\n]
comment = "#" char*
char = continuation / [^\r\n]
continuation = "\\" newline
newline = "\r"? "\n"
eol = newline / !.
_ = (continuation / [ \t])*
__ = (continuation / [ \t])+
