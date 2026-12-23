# An @ and a # that stay plain text

`inText()` in `src/crew/job.ts` is there so that text from a model or from SonarQube cannot become a mention or a link to another pull request. It prevents neither, and it breaks the text:

1. It turns `@` into `&#64;`, and its next line turns the `#64` in that into `&#35;64`. So [pull request 30](https://github.com/Kavya-Jain-coder/picomatch/pull/30) shows `a simple &#64;() branch`, with a link to pull request 64.
2. An entity protects nothing, because GitHub decodes it first and links afterwards. `&#64;octocat` and `&commat;octocat` become a mention that notifies somebody, and `&#35;12` becomes a link to pull request 12. Checked today with GitHub's own renderer (`POST /markdown`, mode `gfm`).

A code span works, in a paragraph and in a table cell: GitHub links nothing in `` `@octocat` ``, `` `@SonarSource/team` ``, `` `#12` `` and `` `GH-12` ``. (An empty comment after the sign, `@<!-- -->octocat`, works in a paragraph only. In a table cell it is a mention all the same.) So put a code span around the sign and what GitHub would link with it, and leave an `@` or `#` alone that GitHub does not link, such as the one in `@()`. `GH-12` counts in any case of its letters. No replacement may work on the result of another one, so go over the text once.

Test it with one text that has all of them: `@octocat`, `@()`, `#12`, `GH-12`, `<b>`, `&amp;`, `|`, `*`, a backslash and a backtick. Test it also in the table of a pull request and in the comment about SonarQube's last word, which must still be recognised when the crew asks whether it is there already.

A real shift is running on this computer. Start no crew outside your tests, end no process that you did not start, and run `npm run check` only once, at the end. One commit.
