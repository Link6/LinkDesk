"""Package only verified macOS binaries. Preserve Mach-O bytes,
POSIX execution modes and framework links even on a Windows build host."""
import json
import os
from pathlib import Path
import plistlib
import posixpath
import stat
import sys
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
CONTENTS = 'LinkDesk.app/Contents/'
RES = CONTENTS + 'Resources/'
BUNDLE = 'app.linkdesk.desktop'
REGULAR = stat.S_IFREG | 0o644
EXEC = stat.S_IFREG | 0o755


def check(condition, message):
    if not condition:
        raise ValueError(message)


def rebrand(filename, data, version):
    name = filename.replace('Electron.app/', 'LinkDesk.app/', 1).replace('Electron Helper', 'LinkDesk Helper')
    if name == CONTENTS + 'MacOS/Electron':
        name = CONTENTS + 'MacOS/LinkDesk'
    if name == CONTENTS + 'Info.plist':
        info = plistlib.loads(data)
        # Electron's integrity dictionary describes its demo app only.
        info.pop('ElectronAsarIntegrity', None)
        info.update(CFBundleDisplayName='LinkDesk', CFBundleName='LinkDesk', CFBundleExecutable='LinkDesk',
                    CFBundleIconFile='LinkDesk.icns', CFBundleIdentifier=BUNDLE,
                    CFBundleShortVersionString=version, CFBundleVersion=version,
                    LSApplicationCategoryType='public.app-category.productivity',
                    NSLocalNetworkUsageDescription='LinkDesk 需要访问本地网络以发现和连接你选择的电脑。',
                    NSBonjourServices=['_rfb._tcp'])
        data = plistlib.dumps(info)
    elif name.startswith(CONTENTS + 'Frameworks/LinkDesk Helper') and name.endswith('/Contents/Info.plist'):
        info = plistlib.loads(data)
        helper = name.split('/')[3][:-4]
        role = helper[len('LinkDesk Helper'):].strip(' ()').lower()
        info.update(CFBundleIdentifier=BUNDLE + '.helper' + ('.' + role if role else ''),
                    CFBundleExecutable=helper, CFBundleDisplayName=helper, CFBundleName=helper,
                    CFBundleShortVersionString=version, CFBundleVersion=version)
        data = plistlib.dumps(info)
    return name, data


def entries(stage, shell, version):
    with ZipFile(shell) as source:
        for item in source.infolist():
            name = item.filename
            if not name.startswith('Electron.app/'):
                if name in ('LICENSE', 'LICENSES.chromium.html'):
                    yield RES + 'licenses/Electron/' + name, source.read(item), REGULAR
                continue
            if name in ('Electron.app/Contents/Resources/default_app.asar', 'Electron.app/Contents/Resources/electron.icns'):
                continue
            name, data = rebrand(name, source.read(item), version)
            yield name, data, item.external_attr >> 16
    for file in sorted(stage.rglob('*')):
        if file.is_file():
            check(not file.is_symlink(), 'Unapproved staging symlink')
            name = file.relative_to(stage).as_posix()
            yield RES + name, file.read_bytes(), EXEC if name in ('native/linkdesk.node', 'app/ClipboardOwner') else REGULAR
    yield 'Mac 使用说明.md', (ROOT / 'docs' / 'MAC.md').read_bytes(), REGULAR
    for name in ('LinkDesk-Image.command', 'LinkDesk-Image.applescript', 'README.md'):
        data = (ROOT / 'extras' / name).read_bytes().replace(b'\r\n', b'\n')
        yield 'extras/' + name, data, EXEC if name.endswith('.command') else REGULAR


def write(file, args):
    with ZipFile(file, 'w') as out:
        for name, data, mode in entries(*args):
            item = ZipInfo(name)
            item.create_system = 3
            item.external_attr = mode << 16 | (16 if name.endswith('/') else 0)
            if stat.S_ISLNK(mode) or name.endswith('/'):
                out.writestr(item, data)
            else:
                out.writestr(item, data, compress_type=ZIP_DEFLATED, compresslevel=6)


def verify(file, args):
    version = args[-1]
    with ZipFile(file) as bundle:
        names = set(bundle.namelist())
        check(len(names) == len(bundle.namelist()), 'Duplicate zip entries')
        check(not any(s.startswith('/') or set(s.split('/')) & {'..', '.git', '.cache', 'devices.json',
                      'vault', 'update-private.pem', 'default_app.asar'} or s.lower().endswith(('.msi', '.exe')) or s.endswith('/zdesk')
                      for s in names), 'Unexpected Windows or local resource')
        expected = set()
        links = 0
        for name, contents, mode in entries(*args):
            expected.add(name)
            check(bundle.getinfo(name).external_attr >> 16 == mode, 'Mode mismatch for ' + name)
            check(bundle.read(name) == contents, 'Content mismatch for ' + name)
            if stat.S_ISLNK(mode):
                target = contents.decode()
                dest = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                check(dest.startswith(CONTENTS + 'Frameworks/'), 'Framework link escaped bundle')
                # Electron uses a second symlink from Versions/Current to Versions/A.
                resolved = dest.replace('/Versions/Current/', '/Versions/A/')
                check(resolved in names or resolved + '/' in names, 'Missing target ' + resolved)
                links += 1
        check(expected == names and links > 0, 'Unexpected archive layout')
        app = json.loads(bundle.read(RES + 'app/package.json'))
        check(app['version'] == version and app['productName'] == 'LinkDesk', 'Application version')
        check(RES + 'app/' + app['main'] in names and RES + 'app/frontend/dist/viewer.cjs' in names, 'Missing entrypoint')
        for page in ('home.js', 'file-dialog.js'):
            check(RES + 'app/frontend/dist/' + page in names, 'Missing renderer ' + page)
        check(not any(s.startswith(RES + 'client/') for s in names), 'Unexpected second client')
        check(RES + 'native/module.json' in names, 'Missing native module receipt')
        check(bundle.read(RES + 'LinkDesk.icns')[:4] == b'icns', 'Missing application icon')
        executables = [RES + 'native/linkdesk.node', RES + 'app/ClipboardOwner']
        for name in names:
            if name.endswith('.app/Contents/Info.plist'):
                info = plistlib.loads(bundle.read(name))
                check(info['CFBundleVersion'] == version and info['CFBundleIdentifier'].startswith(BUNDLE), name)
                executables.append(posixpath.dirname(name) + '/MacOS/' + info['CFBundleExecutable'])
        check(len(executables) == 7, 'Expected launcher, clipboard owner, module and four helpers')
        for name in executables:
            check(bundle.getinfo(name).external_attr >> 16 & 0o111, 'Missing executable bit ' + name)
            check(bundle.read(name)[:8] == bytes.fromhex('cffaedfe0c000001'), 'Expected arm64 Mach-O ' + name)
        print('PASS macOS ARM64 bundle, %d executables, %d framework links, %d entries' %
              (len(executables), links, len(names)))


def main():
    action, archive, stage, shell, version = sys.argv[1:]
    args = Path(stage), Path(shell), version
    if action == 'verify':
        verify(archive, args)
        return
    check(action == 'build', 'Expected build or verify')
    with tempfile.TemporaryDirectory(dir=Path(archive).parent) as tmp:
        output = Path(tmp) / Path(archive).name
        write(output, args)
        verify(output, args)
        os.replace(output, archive)


if __name__ == '__main__':
    main()
