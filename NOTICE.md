# Copyright and licensing notices

## Corro

Copyright © 2026 Juan José Montiel Pérez (kastwey) and contributors.

Unless a file or package states otherwise, original code, documentation and
repository-authored content in this repository are licensed under the GNU Affero General
Public License version 3 only (`AGPL-3.0-only`). The complete license is in
[LICENSE](LICENSE).

Contributors retain copyright in their contributions and license them under the repository
terms described in [CONTRIBUTING.md](CONTRIBUTING.md).

External `.corro` packages loaded by the engine are independent content. Their authors may
choose their own licenses. Packages distributed in this repository follow the repository
license for original content unless their package files state otherwise.

## Third-party software

Corro uses third-party dependencies declared in the .NET project files and npm lockfiles.
Those dependencies retain their own licenses; they are not relicensed under the AGPL by
being used with Corro.

### Stockfish

The chess bots are played by [Stockfish](https://stockfishchess.org/) 19 (release `sf_19`),
copyright © the Stockfish developers, licensed under the GNU General Public License version 3.
The binary is not part of this repository. [`tools/install-stockfish.ps1`](tools/install-stockfish.ps1)
downloads the official, unmodified build, and a published server or Docker image carries it in
`Engines/stockfish/` together with its license (`Copying.txt`) and a notice of where its source is
(`SOURCE.txt`). Corro runs it as a separate process and talks to it over the UCI text protocol.

- Source code: <https://github.com/official-stockfish/Stockfish/tree/sf_19>
- Neural network embedded in the build: <https://data.stockfishchess.org/nn/nn-1a298aa575a0.nnue>

Whoever redistributes a build that contains the engine must keep those two files beside it.

## Third-party media

Third-party sounds retain the licenses listed in their attribution files:

- [engine platform sounds](server/Assets/Sounds/ATTRIBUTIONS.md);
- [shared earcon sources](sound-commons/ATTRIBUTIONS.md);
- each bundled package's `CREDITS.md` file under [server/Packages](server/Packages).

Only media whose stated license permits redistribution is included. Attribution notices
must remain with redistributed copies where their source license requires it.
