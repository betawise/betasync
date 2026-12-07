// The transport owns USB packet boundaries; the protocol consumes an exact byte stream.
export class WebUSBTransport {
  constructor(device, { timeout = 10000 } = {}) {
    this.device = device;
    this.timeout = timeout;
    this.tail = new Uint8Array();
    this.closed = false;
  }

  async bounded(operation, label = 'USB operation') {
    let timer;
    try {
      return await Promise.race([
        operation,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.closed = true;
            // Abort the session rather than retrying into a potentially misaligned stream.
            void this.device.close().catch(() => {});
            reject(new Error(`${label} timed out. Reconnect the Neo.`));
          }, this.timeout);
        }),
      ]);
    } catch (error) {
      if (error.message.startsWith(label)) throw error;
      throw new Error(`${label}: ${error.message}`, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  async open() {
    if (this.device.vendorId !== 0x081e || this.device.productId !== 0xbd01) {
      throw new Error('Select a Neo already in direct USB mode (081e:bd01).');
    }
    try {
      await this.bounded(this.device.open(), 'Opening USB device');
      const configuration = this.device.configuration || this.device.configurations[0];
      if (!configuration) throw new Error('Neo has no USB configuration.');
      if (!this.device.configuration)
        await this.bounded(
          this.device.selectConfiguration(configuration.configurationValue),
          'Selecting USB configuration',
        );
      const candidates = this.device.configuration.interfaces.flatMap((iface) =>
        iface.alternates.map((alt) => ({ iface, alt })),
      );
      // Stock Neo 3.15 advertises class 02/subclass 01/protocol 00, despite
      // speaking the proprietary direct protocol. Also allow a custom ff personality.
      const match = candidates.find(
        ({ alt }) =>
          (alt.interfaceClass === 0xff ||
            (alt.interfaceClass === 0x02 &&
              alt.interfaceSubclass === 0x01 &&
              alt.interfaceProtocol === 0)) &&
          alt.endpoints.some((ep) => ep.type === 'bulk' && ep.direction === 'in') &&
          alt.endpoints.some((ep) => ep.type === 'bulk' && ep.direction === 'out'),
      );
      if (!match)
        throw new Error(
          'No supported Neo direct bulk interface. Keyboard mode cannot be claimed by WebUSB.',
        );
      this.interfaceNumber = match.iface.interfaceNumber;
      await this.bounded(
        this.device.claimInterface(this.interfaceNumber),
        'Claiming USB interface',
      );
      // Re-selecting an already active alternate needlessly reinitializes some
      // legacy endpoints and can race the first transport request.
      if (match.iface.alternate?.alternateSetting !== match.alt.alternateSetting) {
        await this.bounded(
          this.device.selectAlternateInterface(this.interfaceNumber, match.alt.alternateSetting),
          'Selecting USB alternate interface',
        );
      }
      this.input = match.alt.endpoints.find((ep) => ep.type === 'bulk' && ep.direction === 'in');
      this.output = match.alt.endpoints.find((ep) => ep.type === 'bulk' && ep.direction === 'out');
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async write(bytes) {
    if (this.closed) throw new Error('USB session is closed.');
    for (let offset = 0; offset < bytes.length;) {
      const part = bytes.subarray(offset, offset + Math.min(64, this.output.packetSize));
      const result = await this.bounded(
        this.device.transferOut(this.output.endpointNumber, part),
        'USB bulk OUT',
      );
      if (result.status !== 'ok' || result.bytesWritten !== part.length)
        throw new Error('Incomplete USB write.');
      offset += part.length;
    }
  }

  async read(length) {
    if (this.closed) throw new Error('USB session is closed.');
    if (!Number.isInteger(length) || length < 0 || length > 0x80000)
      throw new Error('Invalid USB read length.');
    const result = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      if (!this.tail.length) {
        // Request a known remaining payload in packet-aligned batches. Oversized
        // header reads can hang when a legacy 8-byte endpoint sends no ZLP.
        const requested =
          Math.ceil(
            Math.min(length - offset, 1024, this.input.packetSize * 16) / this.input.packetSize,
          ) * this.input.packetSize;
        const incoming = await this.bounded(
          this.device.transferIn(this.input.endpointNumber, requested),
          'USB bulk IN',
        );
        if (incoming.status !== 'ok' || !incoming.data?.byteLength)
          throw new Error('Empty or failed USB read.');
        this.tail = new Uint8Array(
          incoming.data.buffer,
          incoming.data.byteOffset,
          incoming.data.byteLength,
        ).slice();
      }
      const take = Math.min(length - offset, this.tail.length);
      result.set(this.tail.subarray(0, take), offset);
      this.tail = this.tail.slice(take);
      offset += take;
    }
    return result;
  }

  async close() {
    this.closed = true;
    this.tail = new Uint8Array();
    // close() releases claims; no device reset, restart, or data write on disconnect.
    if (this.device.opened) await this.bounded(this.device.close());
  }
}
