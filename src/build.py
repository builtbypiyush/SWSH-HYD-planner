"""Build index.html from src/index.src.html: inline the design tokens and the shared planner CSS. Run from the repo root."""
s = open('src/index.src.html').read()
s = s.replace('{{TOKENS}}', open('src/tokens.html').read()).replace('{{CSS}}', open('src/planner.css').read())
open('index.html', 'w').write(s)
print('index.html built')
