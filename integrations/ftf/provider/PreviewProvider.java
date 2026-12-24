package etcodehome.freeterraforged.client.gui.screen.presetconfig;

import com.google.gson.JsonParser;
import com.mojang.serialization.JsonOps;

import etcodehome.freeterraforged.data.worldgen.preset.settings.Preset;
import etcodehome.freeterraforged.data.worldgen.preset.settings.Presets;
import etcodehome.freeterraforged.registries.FTFRegistries;
import etcodehome.freeterraforged.world.worldgen.GeneratorContext;
import etcodehome.freeterraforged.world.worldgen.cell.Cell;
import etcodehome.freeterraforged.world.worldgen.cell.heightmap.PreviewGrid;
import etcodehome.freeterraforged.world.worldgen.densityfunction.CellSampler;

import net.minecraft.SharedConstants;
import net.minecraft.core.Holder;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.data.registries.VanillaRegistries;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.biome.Climate;
import net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterLists;

import terrain.api.TerrainPreview;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** FTF 1.21.1_unstable bridge. Shares the client preview palette without starting a client. */
public final class PreviewProvider implements TerrainPreview {
    private final Climate.ParameterList<Holder<Biome>> vanilla;

    public PreviewProvider() {
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        vanilla =
                VanillaRegistries.createLookup()
                        .lookupOrThrow(Registries.MULTI_NOISE_BIOME_SOURCE_PARAMETER_LIST)
                        .getOrThrow(MultiNoiseBiomeSourceParameterLists.OVERWORLD)
                        .value()
                        .parameters();
    }

    @Override
    public Session open(long seed, String input) {
        var preset =
                switch (input) {
                    case "default" -> Presets.makeFTFDefault();
                    case "single" -> Presets.makeSingleContinent();
                    case "tall" -> Presets.makeTallMountains();
                    default ->
                            Preset.DIRECT_CODEC
                                    .parse(JsonOps.INSTANCE, JsonParser.parseString(input))
                                    .getOrThrow();
                };
        var json =
                Preset.DIRECT_CODEC.encodeStart(JsonOps.INSTANCE, preset).getOrThrow().toString();
        var registry = RegistryAccess.fromRegistryOfRegistries(BuiltInRegistries.REGISTRY).freeze();
        var lookup = preset.buildPreviewLookups(registry).lookupOrThrow(FTFRegistries.NOISE);
        return new World(new GeneratorContext(preset, lookup, seed), json);
    }

    private final class World implements Session {
        private final GeneratorContext context;
        private final String json;

        World(GeneratorContext context, String json) {
            this.context = context;
            this.json = json;
        }

        private Cell filteredCell(int x, int z) {
            var chunk = context.filteredChunkCache.getFilteredChunk(x >> 4, z >> 4);
            return chunk[(z & 15) * 16 + (x & 15)];
        }

        private Holder<Biome> biome(Cell cell) {
            // Vanilla surface climate lookup only. Independent of installed biome replacement mods.
            var c = CellSampler.Field.CONTINENT.read(cell, context.heightmap);
            var w = CellSampler.Field.WEIRDNESS.read(cell, context.heightmap);
            return vanilla.findValue(
                    new Climate.TargetPoint(
                            Climate.quantizeCoord(cell.temperature),
                            Climate.quantizeCoord(cell.moisture),
                            Climate.quantizeCoord(c),
                            Climate.quantizeCoord(cell.erosion),
                            0,
                            Climate.quantizeCoord(w)));
        }

        private static float[] field(Map<String, float[]> fields, String name, int size) {
            var values = new float[size * size];
            fields.put(name, values);
            return values;
        }

        @Override
        public Tile sample(Request request) {
            int n = request.size(), step = request.spacing();
            var levels = context.levels;
            var fields = new LinkedHashMap<String, float[]>();
            var colors = new LinkedHashMap<String, int[]>();
            var elevation = field(fields, "elevation", n);
            var water = field(fields, "water", n);
            var terrain = field(fields, "terrain", n);
            var biome = field(fields, "biome", n);
            var temperature = field(fields, "temperature", n);
            var moisture = field(fields, "moisture", n);
            var erosion = field(fields, "erosion", n);
            var sediment = field(fields, "sediment", n);
            var continentalness = field(fields, "continentalness", n);
            var weirdness = field(fields, "weirdness", n);
            var riverMask = field(fields, "riverMask", n);
            var modes = RenderMode.values();
            int[][] tint = new int[modes.length][n * n];
            for (int i = 0; i < modes.length; i++) colors.put(modes[i].name(), tint[i]);
            var terrainIds = new LinkedHashMap<String, Integer>();
            var biomeIds = new LinkedHashMap<String, Integer>();
            var palette = new LinkedHashMap<String, Integer>();
            var grid =
                    step == 1
                            ? null
                            : PreviewGrid.generateZoomed(
                                            context.heightmap,
                                            context.filters,
                                            request.x(),
                                            request.z(),
                                            step,
                                            n,
                                            () -> false)
                                    .join();
            for (int j = 0; j < n; j++) {
                int z = request.z() + (j - n / 2) * step;
                for (int i = 0; i < n; i++) {
                    int x = request.x() + (i - n / 2) * step;
                    Cell cell = grid == null ? filteredCell(x, z) : grid.getCell(i, j);
                    int k = j * n + i;
                    var holder = biome(cell);
                    var biomeKey = holder.unwrapKey().orElseThrow().location();
                    var id = biomeKey.toString();
                    int biomeColor =
                            palette.computeIfAbsent(
                                    id, ignored -> BiomePreviewColors.color(holder, biomeKey));
                    elevation[k] = cell.height * levels.terrainScaleFactor;
                    water[k] =
                            (cell.riverWaterLevel > 0 ? cell.riverWaterLevel : levels.water)
                                    * levels.terrainScaleFactor;
                    terrain[k] =
                            terrainIds.computeIfAbsent(
                                    cell.terrain.getName(), ignored -> terrainIds.size());
                    biome[k] = biomeIds.computeIfAbsent(id, ignored -> biomeIds.size());
                    temperature[k] = cell.temperature;
                    moisture[k] = cell.moisture;
                    erosion[k] = cell.erosion;
                    sediment[k] = cell.sediment;
                    continentalness[k] = cell.continentalness;
                    weirdness[k] = cell.weirdness;
                    riverMask[k] = cell.riverMask;
                    for (int c = 0; c < modes.length; c++)
                        tint[c][k] = modes[c].getColor(cell, levels, biomeColor);
                }
            }
            return new Tile(
                    levels.water * levels.terrainScaleFactor,
                    levels.worldHeight,
                    PreviewGrid.shouldSampleRivers(step, n),
                    json,
                    fields,
                    colors,
                    Map.of(
                            "terrain",
                            List.copyOf(terrainIds.keySet()),
                            "biome",
                            List.copyOf(biomeIds.keySet())));
        }

        @Override
        public void close() {
            context.close();
        }
    }
}
