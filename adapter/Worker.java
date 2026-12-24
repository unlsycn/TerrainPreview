package terrain.adapter;

import terrain.api.TerrainPreview;
import terrain.api.TerrainPreview.Request;
import terrain.api.TerrainPreview.Tile;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ServiceLoader;
import java.util.zip.GZIPOutputStream;

/** One connection, one sequential generator, many preview requests. */
public final class Worker implements AutoCloseable {
    private final TerrainPreview provider;
    private TerrainPreview.Session session;
    private String activePreset;
    private long activeSeed;

    Worker(TerrainPreview provider) {
        this.provider = provider;
    }

    private static void writeText(DataOutputStream out, String s) throws IOException {
        byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
        out.writeInt(bytes.length);
        out.write(bytes);
    }

    private static String readPreset(DataInputStream in) throws IOException {
        int n = in.readInt();
        if (n < 1 || n > 1 << 20) throw new IOException("Invalid preset length");
        byte[] bytes = new byte[n];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private Tile query(long seed, String preset, Request q) {
        if (session == null || activeSeed != seed || !preset.equals(activePreset)) {
            close();
            session = provider.open(seed, preset);
            activeSeed = seed;
            activePreset = preset;
        }
        return session.sample(q);
    }

    byte[] capture(long seed, String preset, Request q, String version) throws IOException {
        Tile tile = query(seed, preset, q);
        int count = q.size() * q.size();
        var bytes = new ByteArrayOutputStream();
        try (var out =
                new DataOutputStream(new BufferedOutputStream(new GZIPOutputStream(bytes)))) {
            out.writeInt(0x54505631); // TPV1
            out.writeLong(seed);
            out.writeInt(q.x());
            out.writeInt(q.z());
            out.writeInt(q.size());
            out.writeInt(q.spacing());
            out.writeFloat(tile.sea());
            out.writeFloat(tile.ceiling());
            out.writeBoolean(tile.rivers());
            writeText(out, version);
            writeText(out, preset.startsWith("{") ? "custom" : preset);
            writeText(out, tile.presetJson());
            out.writeInt(tile.dictionaries().size());
            for (String key : tile.dictionaries().keySet().stream().sorted().toList()) {
                writeText(out, key);
                var names = tile.dictionaries().get(key);
                out.writeInt(names.size());
                for (String name : names) writeText(out, name);
            }
            out.writeInt(tile.fields().size());
            for (var entry : tile.fields().entrySet()) {
                writeText(out, entry.getKey());
                if (entry.getValue().length != count) throw new IOException("Invalid field size");
                for (float value : entry.getValue()) {
                    if (!Float.isFinite(value))
                        throw new IOException("Non-finite " + entry.getKey());
                    out.writeFloat(value);
                }
            }
            out.writeInt(tile.colors().size());
            for (var entry : tile.colors().entrySet()) {
                writeText(out, entry.getKey());
                if (entry.getValue().length != count) throw new IOException("Invalid color size");
                for (int color : entry.getValue()) out.writeInt(Integer.reverseBytes(color));
            }
        }
        return bytes.toByteArray();
    }

    void serve(DataInputStream in, DataOutputStream out, String version) throws IOException {
        while (true) {
            long seed;
            try {
                seed = in.readLong();
            } catch (EOFException end) {
                return;
            }
            int x = in.readInt(), z = in.readInt(), size = in.readInt(), spacing = in.readInt();
            String preset = readPreset(in);
            try {
                var payload = capture(seed, preset, new Request(x, z, size, spacing), version);
                out.writeInt(payload.length);
                out.write(payload);
            } catch (RuntimeException ex) {
                ex.printStackTrace(System.err);
                close();
                var data = ex.toString().getBytes(StandardCharsets.UTF_8);
                int n = Math.min(data.length, 2048);
                out.writeInt(-n);
                out.write(data, 0, n);
            }
            out.flush();
        }
    }

    @Override
    public void close() {
        if (session != null) {
            var old = session;
            session = null;
            old.close();
        }
    }

    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(System.getenv("TP_WORKER_PORT"));
        var provider = ServiceLoader.load(TerrainPreview.class).findFirst().orElseThrow();
        try (var socket = new Socket("127.0.0.1", port);
                var in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
                var out = new DataOutputStream(new BufferedOutputStream(socket.getOutputStream()));
                var worker = new Worker(provider)) {
            out.writeBytes(System.getenv("TP_WORKER_TOKEN"));
            out.flush();
            worker.serve(in, out, System.getenv().getOrDefault("TP_FTF_VERSION", "local"));
        }
    }
}
