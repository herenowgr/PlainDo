"""Package the PlainDo and dependency notices for the Android release."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
CORE_PACKAGES = ('@plaindo/dav-core', '@plaindo/gtdtxt-core', '@plaindo/gtdtxt-dav')


def mit_license(package_root):
    license_path = package_root / 'LICENSE'
    contents = license_path.read_bytes()
    if not contents.startswith(b'MIT License') or b'Permission is hereby granted' not in contents:
        raise ValueError(f'Expected an MIT license in {license_path.relative_to(ROOT)}.')
    return contents


def notice_files():
    lock = json.loads((ROOT / 'package-lock.json').read_text(encoding='utf-8'))['packages']
    notices = {'PlainDo/LICENSE': mit_license(ROOT)}
    for name in CORE_PACKAGES:
        package_root = ROOT / 'node_modules' / name
        installed = json.loads((package_root / 'package.json').read_text(encoding='utf-8'))
        pinned = lock[f'node_modules/{name}']
        if (
            installed['name'] != name
            or installed['version'] != pinned['version']
            or installed['license'] != 'MIT'
            or pinned['license'] != 'MIT'
        ):
            raise ValueError(f'Expected the locked MIT package for {name}.')
        notices[f'{name}/LICENSE'] = mit_license(package_root)

    diff_root = ROOT / 'node_modules' / 'diff'
    diff_package = json.loads((diff_root / 'package.json').read_text(encoding='utf-8'))
    pinned_diff = lock['node_modules/diff']
    if (
        diff_package['name'] != 'diff'
        or diff_package['version'] != pinned_diff['version']
        or diff_package['license'] != 'BSD-3-Clause'
        or pinned_diff['license'] != 'BSD-3-Clause'
    ):
        raise ValueError('Expected the locked BSD-3-Clause package for jsdiff.')
    diff_license = (diff_root / 'LICENSE').read_bytes()
    if not diff_license.startswith(b'BSD 3-Clause License'):
        raise ValueError('Expected the jsdiff BSD 3-Clause license text.')
    notices['jsdiff/LICENSE'] = diff_license

    recorder_root = ROOT / 'node_modules' / 'mediabunny'
    recorder_package = json.loads((recorder_root / 'package.json').read_text(encoding='utf-8'))
    pinned_recorder = lock['node_modules/mediabunny']
    if (
        recorder_package['name'] != 'mediabunny'
        or recorder_package['version'] != pinned_recorder['version']
        or recorder_package['license'] != 'MPL-2.0'
        or pinned_recorder['license'] != 'MPL-2.0'
    ):
        raise ValueError('Expected the locked MPL-2.0 package for Mediabunny.')
    recorder_license = (recorder_root / 'LICENSE').read_bytes()
    if not recorder_license.startswith(b'Mozilla Public License Version 2.0'):
        raise ValueError('Expected the Mediabunny MPL-2.0 license text.')
    notices['mediabunny/LICENSE'] = recorder_license

    holidays = (ROOT / 'src/calendar/holidays.LICENSE.txt').read_bytes()
    if b'CC BY-SA 4.0' not in holidays:
        raise ValueError('Expected the CC BY-SA license of the holiday data.')
    notices['holidays/LICENSE'] = holidays

    dav_notices = ROOT / 'node_modules' / '@plaindo/dav-core/licenses'
    supplemental = sorted(path for path in dav_notices.iterdir() if path.is_file())
    if not supplemental:
        raise ValueError('DAV Core supplemental notices are missing.')
    for path in supplemental:
        contents = path.read_bytes()
        if not contents.strip():
            raise ValueError(f'DAV Core supplemental notice {path.name} is empty.')
        notices[f'@plaindo/dav-core/licenses/{path.name}'] = contents
    return notices


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    output = parser.parse_args().output
    notices = notice_files()
    with ZipFile(output, 'w') as archive:
        for name, contents in notices.items():
            archive.writestr(ZipInfo(name), contents)
    with ZipFile(output) as archive:
        if archive.namelist() != list(notices) or any(archive.read(name) != contents for name, contents in notices.items()):
            raise ValueError('Packaged notices do not match their source files.')
    print(f'Verified {len(notices)} notice files in {output.name}.')


if __name__ == '__main__':
    main()
