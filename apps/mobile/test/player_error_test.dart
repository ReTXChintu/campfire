import 'package:campfire_mobile/widgets/media_kit_video_player.dart';
import 'package:flutter_test/flutter_test.dart';

/// The player's errors are said in words a viewer reads, not mpv's.
void main() {
  test('a dropped connection says so, and that it is being sorted out', () {
    for (final raw in [
      'tcp: Connection to tcp://187.127.179.114:50001 failed: Connection timed out',
      'Failed to open http://x/api/stream/a: Connection refused',
      'http: HTTP error 502 Bad Gateway',
      'Network is unreachable',
    ]) {
      expect(playerErrorText(raw), startsWith('Your connection dropped'), reason: raw);
      expect(playerErrorText(raw), isNot(contains('tcp')));
    }
  });

  test('other failures get their own plain words', () {
    expect(playerErrorText('HTTP error 403 Forbidden'), contains('Close it and open it again'));
    expect(playerErrorText('HTTP error 404 Not Found'), "This video isn't there any more.");
    expect(playerErrorText('Failed to initialize a decoder for codec av1'), contains("format can't be played"));
    expect(playerErrorText('mpv: something odd'), startsWith('Something went wrong'));
  });
}
