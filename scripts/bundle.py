# Makes the ZIP that GitHub sends to AWS. Include the files the live site needs.
"""Package runtime files only; extend ALLOWED_DIRS as the app grows."""
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ALLOWED_FILES = ['package.json', 'package-lock.json', 'Procfile', 'server.js',
                 'scripts/migrate-page-photos-to-s3.js']
ALLOWED_DIRS = ['src', 'public', 'views', 'routes', 'controllers', 'models', 'middleware', '.ebextensions', '.platform']
paths = [ROOT / name for name in ALLOWED_FILES]
for folder in ALLOWED_DIRS:
    paths.extend(p for p in (ROOT / folder).rglob('*') if p.is_file())
for path in paths:
    if path.is_symlink() or any(part.startswith('.env') or part in ('.git', 'node_modules', '.aws') for part in path.relative_to(ROOT).parts) or path.suffix in ('.pem', '.key'):
        raise ValueError(f'Unsafe bundle path: {path.relative_to(ROOT)}')
    if not path.is_file():
        raise FileNotFoundError(path)
(ROOT / 'dist').mkdir(exist_ok=True)
with zipfile.ZipFile(ROOT / 'dist/intex.zip', 'w', zipfile.ZIP_DEFLATED) as bundle:
    for path in sorted(set(paths)):
        bundle.write(path, path.relative_to(ROOT))
print(f'Created dist/intex.zip with {len(set(paths))} runtime files')
