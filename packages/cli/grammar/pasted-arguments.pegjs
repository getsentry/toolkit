// Grammar for one argument that may hold several IDs or targets: agents paste
// or pipe lists, separated by spaces or line breaks, as one argument.
//
// It returns the words of the argument, except that a `@local/<session>`
// target stays whole when the session's name has spaces.
//
// `splitNewlineArg()` (src/lib/arg-parsing.ts) runs it. It accepts any input.
// `pnpm run generate:grammar` compiles it, with the types in
// pasted-arguments.d.ts, into the gitignored src/generated/.

argument
  = _ !severalIds t:localTarget _ end { return [t]; }
  / _ @(@word _)* end

// `@local/<session>`, maybe with an ID after it, on one line. A second
// `@local/` starts another target.
localTarget
  = $("@local/" nonSpace* (" " !(_ end / "@local/") nonSpace*)+)

// The last word is a hex ID (`@local/web <trace-id>`), or the first and last
// name numeric ones (`@local/1 2`, but not the session `@local/build 12`)
severalIds
  = (!(hexId _ end) word _)+ hexId _ end
  / (!("/" digits space) nonSpace)+ "/" digits space _
    (!(digits _ end) word _)* digits _ end

hexId = [0-9a-f-]i|32..36|

digits = [0-9]+

word = $nonSpace+

nonSpace = !space @.

_ = space*

// What `\s` matches in JavaScript
space
  = [ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]

end = !.
