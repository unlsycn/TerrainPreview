{
  description = "Terrain Preview · headless terrain sampling and WebGL viewer";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/23bf3288d87fd6d46b0f2ef6e7050b770839f5d6";
  # The last nixpkgs series with Intel Mac support.
  inputs.intelMac.url = "github:NixOS/nixpkgs/3c1b4aef12b6d7161428c0a4caf721a9ebc69277";

  outputs = { nixpkgs, intelMac, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      perSystem = nixpkgs.lib.genAttrs systems (system:
        let
          pkgs = (if system == "x86_64-darwin" then intelMac else nixpkgs).legacyPackages.${system};
          jdk = pkgs.jdk21;
          node = pkgs.nodejs_24;
          # Compile-only API. The provider and its runtime belong to the host.
          api = pkgs.runCommand "terrain-api" { nativeBuildInputs = [ jdk ]; } ''
            javac --release 21 -proc:none -encoding UTF-8 -d "$out" ${./contract}/TerrainPreview.java
          '';
          adapter = pkgs.runCommand "terrain-adapter" { nativeBuildInputs = [ jdk ]; } ''
            mkdir -p "$out/share/terrain-preview"
            javac --release 21 -proc:none -encoding UTF-8 -cp ${api} -d classes ${./adapter}/Worker.java
            jar --create --date=2000-01-01T00:00:00Z --file "$out/share/terrain-preview/worker.jar" -C classes .
          '';
          deps = pkgs.importNpmLock { npmRoot = ./.; };
          web = pkgs.runCommand "terrain-preview-web" { nativeBuildInputs = [ node ]; } ''
            export HOME="$TMPDIR"
            cp ${deps}/package*.json .
            cp ${./tsconfig.json} tsconfig.json
            cp -r ${./src} src
            cp -r ${./public} public
            cp -r ${./scripts} scripts
            npm ci --offline --ignore-scripts --no-audit --no-fund
            npm run build
            cp -r build/web "$out"
          '';
          # Keep the offline runtime free of the JDK and all game files.
          makeViewer = live:
            let
              name = if live then "terrain-preview" else "terrain-preview-offline";
              runtime = pkgs.runCommand (name + "-runtime") { } ''
                mkdir -p "$out/build"
                ln -s ${web} "$out/build/web"
                cp -r ${./server} "$out/server"
                ${pkgs.lib.optionalString live ''
                  ln -s ${./integrations} "$out/integrations"
                  ln -s ${./contract} "$out/contract"
                ''}
              '';
            in pkgs.writeShellScriptBin "terrain-preview" ''
              ${pkgs.lib.optionalString live ''
                export JAVA_HOME="${jdk.home}"
                export TERRAIN_ADAPTER="${adapter}/share/terrain-preview/worker.jar"
              ''}
              exec ${node}/bin/node ${runtime}/server/main.mjs "$@"
            '';
          offline = makeViewer false;
          viewer = makeViewer true;
          app = drv: {
            type = "app";
            program = "${drv}/bin/terrain-preview";
            meta.description = "Run the local Terrain Preview server";
          };
        in {
          packages = { inherit web adapter offline; default = viewer; };
          apps = { default = app viewer; offline = app offline; };
          devShells.default = pkgs.mkShellNoCC {
            packages = [ jdk node ];
            JAVA_HOME = jdk.home;
          };
          checks.preview = pkgs.runCommand "terrain-preview-tests" { nativeBuildInputs = [ node jdk ]; } ''
            mkdir -p build
            ln -s ${web} build/web
            ln -s ${./server} server
            cp -r ${./test} test
            node --test test/*.test.mjs
            javac --release 21 -cp ${api}:${adapter}/share/terrain-preview/worker.jar -d tests test/WorkerTest.java
            java -cp tests:${api}:${adapter}/share/terrain-preview/worker.jar terrain.adapter.WorkerTest
            touch "$out"
          '';
        });
    in {
      packages = builtins.mapAttrs (_: v: v.packages) perSystem;
      apps = builtins.mapAttrs (_: v: v.apps) perSystem;
      devShells = builtins.mapAttrs (_: v: v.devShells) perSystem;
      checks = builtins.mapAttrs (_: v: v.checks) perSystem;
    };
}
