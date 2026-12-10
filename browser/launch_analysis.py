"""Launch only the analysis application, regardless of inherited credentials."""

from launch import main


if __name__ == '__main__':
    main(beamline=False)
